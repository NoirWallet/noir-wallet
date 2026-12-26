import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getBitcoinChainId
} from '@/core/chains/registry'
import { nearImplicitAccountIdFromPublicKey, parseNearPublicKey } from '@/core/chains/near'
import type { KeyringCommandPayload } from '@/core/keyring/ports'
import {
  isSoftwareAccountPathFamily,
  type SoftwareAccountPathFamily
} from '@/core/wallet/software-account-path'
import { softwareAccountPreviewIndexes } from '@/core/wallet/account-index'
import {
  getEvmNetworkConfig,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { readRecord } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'

import { credentialSession } from './credential-session'

type PreviewFamily = Exclude<SoftwareAccountPathFamily, 'zcash'>

export function releasedSoftwareAccountFamilies(): ReadonlySet<SoftwareAccountPathFamily> {
  const families = createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(DEFAULT_NETWORK)
  )
    .list()
    .map(chain => chain.family)
    .filter(isSoftwareAccountPathFamily)
  return new Set(families)
}

function readDerivedAddress(
  value: unknown,
  chainId: string
): {
  readonly address: string
  readonly publicKey: string | null
} {
  const account = readRecord(value, 'Preview account')
  if (
    account.chainId !== chainId ||
    !Array.isArray(account.addresses) ||
    account.addresses.length !== 1
  ) {
    throw new Error('Invalid preview account')
  }
  const address = readRecord(account.addresses[0], 'Preview address')
  if (
    typeof address.value !== 'string' ||
    address.value.length === 0 ||
    address.value.length > 256
  ) {
    throw new Error('Invalid preview address')
  }
  if (account.publicKey !== undefined && typeof account.publicKey !== 'string') {
    throw new Error('Invalid preview account')
  }
  return {
    address: address.value,
    publicKey: typeof account.publicKey === 'string' ? account.publicKey : null
  }
}

function payloadFor(family: PreviewFamily, chainId: string, index: number): KeyringCommandPayload {
  if (family === 'evm') return { family: 'evm', chainId, addressIndex: index }
  if (family === 'bitcoin') {
    return {
      family: 'bitcoin',
      chainId,
      addressType: 'p2wpkh',
      accountIndex: index,
      change: false,
      addressIndex: 0
    }
  }
  return { family, chainId, accountIndex: index }
}

function chainIdFor(family: PreviewFamily): string {
  const network = DEFAULT_NETWORK
  if (family === 'evm') return getEvmNetworkConfig(network).chainId
  if (family === 'bitcoin') return getBitcoinChainId(network)
  if (family === 'solana') {
    return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
  }
  return getNearNetworkConfig(network).chainId
}

function receiveAddress(
  family: PreviewFamily,
  derived: {
    readonly address: string
    readonly publicKey: string | null
  }
): string {
  if (family === 'evm') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(derived.address)) throw new Error('Invalid preview account')
    return derived.address
  }
  if (family === 'near') {
    if (derived.publicKey === null) throw new Error('Invalid preview account')
    const implicit = nearImplicitAccountIdFromPublicKey(parseNearPublicKey(derived.publicKey))
    if (implicit !== derived.address) throw new Error('Invalid preview account')
    return implicit
  }
  return derived.address
}

export async function previewSoftwareAccountFamilyAddresses(input: {
  readonly walletId: string
  readonly family: PreviewFamily
  readonly indexes: readonly number[]
}): Promise<readonly { readonly index: number; readonly address: string }[]> {
  const indexes = softwareAccountPreviewIndexes(input.indexes)
  const chainId = chainIdFor(input.family)
  const binding = await credentialSession.getCredentialBinding(input.walletId)
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 60_000,
    maxTimeoutMs: 60_000
  })
  try {
    const rows: { index: number; address: string }[] = []
    for (const index of indexes) {
      const derived = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: payloadFor(input.family, chainId, index)
        },
        value => readDerivedAddress(value, chainId)
      )
      rows.push({ index, address: receiveAddress(input.family, derived) })
    }
    return rows
  } finally {
    await client.destroy().catch(() => undefined)
  }
}
