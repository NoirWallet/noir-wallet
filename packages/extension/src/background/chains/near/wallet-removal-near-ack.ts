import { getNearNetworkConfig, type NearNetwork } from '@/config/networks'
import type { NearChainAccessKey } from '@/core/chains/near/access-keys/model'
import {
  nearPublicKeyFromImplicitAccountId,
  parseNearPublicKey
} from '@/core/chains/near/identifiers'
import { readNearDerivedPublicAccount } from '@/core/chains/near/mnemonic-create'
import { readStoredNearImplicitAddress } from '@/core/chains/near/transfer-signer'
import {
  walletMnemonicHasNearFullAccess,
  type WalletRemovalNearAck
} from '@/core/chains/near/wallet-mnemonic-near-control'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { nearChainAccessKeysFromList } from '@/infrastructure/chains/near/access-keys/chain-snapshot'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near/near-configured-rpc-client'
import { NearRpcError } from '@/infrastructure/chains/near/near-rpc-types'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import { parseRawNearMlDsaAccessKey } from '@/core/keyring/protocol/raw-wallet-engine'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories/indexed-db-storage-v2-repository'
import {
  DEFAULT_NETWORK,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from '@/infrastructure/chains/runtime-network'

import { credentialSession } from '../../wallet/credential-session'

export type { WalletRemovalNearAck } from '@/core/chains/near/wallet-mnemonic-near-control'

type NearChainId = 'near:mainnet' | 'near:testnet'

/**
 * The fields this decision reads. Callers may pass a full storage snapshot.
 */
export type WalletRemovalNearSnapshot = {
  readonly keyDomains: readonly {
    readonly id: string
    readonly source: {
      readonly kind: string
      readonly mnemonicWordCount?: number
    }
  }[]
  readonly accounts: readonly {
    readonly id: string
    readonly keyDomainId: string
    readonly accountIndex: number
  }[]
  readonly chainAccounts: readonly {
    readonly id: string
    readonly scope: {
      readonly keyDomainId: string
      readonly accountId: string
      readonly chainId: string
    }
    readonly derivation: { readonly scheme: string }
    readonly identity: { readonly kind: string; readonly value: string }
  }[]
  readonly addresses: readonly {
    readonly chainAccountId: string
    readonly scheme: string
    readonly value: string
  }[]
}

export type WalletRemovalNearAckDeps = {
  readonly readSnapshot: () => Promise<WalletRemovalNearSnapshot | null>
  readonly currentNetwork: () => Promise<NearNetwork>
  readonly listAccessKeys: (
    nearAccountId: string
  ) => Promise<readonly NearChainAccessKey[] | 'missing' | 'unavailable'>
  readonly deriveEd25519PublicKey: (input: {
    readonly chainId: NearChainId
    readonly accountIndex: number
  }) => Promise<string>
  readonly deriveMlDsaPublicKey: (input: {
    readonly chainId: NearChainId
    readonly accountIndex: number
  }) => Promise<string>
}

export async function decideWalletRemovalNearAck(
  input: { readonly walletId: string; readonly accountId: string },
  deps: WalletRemovalNearAckDeps
): Promise<WalletRemovalNearAck> {
  const snapshot = await deps.readSnapshot()
  if (!snapshot) return { status: 'not-required' }
  const keyDomain = snapshot.keyDomains.find(item => item.id === input.walletId)
  if (!keyDomain || keyDomain.source.kind !== 'software') return { status: 'not-required' }

  const chainId = getNearNetworkConfig(await deps.currentNetwork()).chainId
  const chainAccounts = snapshot.chainAccounts.filter(
    item =>
      item.scope.keyDomainId === input.walletId &&
      item.scope.accountId === input.accountId &&
      item.scope.chainId === chainId
  )
  const chainAccount = chainAccounts[0]
  if (
    chainAccounts.length !== 1 ||
    !chainAccount ||
    chainAccount.derivation.scheme.includes('pea')
  ) {
    return { status: 'not-required' }
  }

  const wordCount = keyDomain.source.mnemonicWordCount === 24 ? 24 : 12
  const identity =
    chainAccount.identity.kind === 'account-identifier' ? chainAccount.identity.value : ''
  const implicitAddress = readStoredNearImplicitAddress(
    snapshot.addresses,
    chainAccount.id,
    identity
  )
  const nearAccountId =
    chainAccount.identity.kind === 'account-identifier'
      ? chainAccount.identity.value
      : implicitAddress
  if (!nearAccountId) return { status: 'unavailable' }

  let ed25519PublicKey: string
  if (implicitAddress) {
    try {
      ed25519PublicKey = nearPublicKeyFromImplicitAccountId(implicitAddress)
    } catch {
      return { status: 'unavailable' }
    }
  } else {
    const account = walletAccount(snapshot, input.walletId, input.accountId)
    if (!account) return { status: 'unavailable' }
    try {
      ed25519PublicKey = parseNearPublicKey(
        await deps.deriveEd25519PublicKey({ chainId, accountIndex: account.accountIndex })
      )
    } catch {
      return { status: 'unavailable' }
    }
  }

  const listed = await deps.listAccessKeys(nearAccountId)
  if (listed === 'missing') return { status: 'not-required' }
  if (listed === 'unavailable') return { status: 'unavailable' }

  // ed25519 FullAccess still controls the account, so a later ML-DSA failure must not block removal.
  if (walletMnemonicHasNearFullAccess({ wordCount: 12, ed25519PublicKey }, listed)) {
    return { status: 'not-required' }
  }
  if (wordCount === 12) return { status: 'required' }

  const account = walletAccount(snapshot, input.walletId, input.accountId)
  if (!account) return { status: 'unavailable' }
  let mlDsaPublicKey: string
  try {
    mlDsaPublicKey = await deps.deriveMlDsaPublicKey({
      chainId,
      accountIndex: account.accountIndex
    })
  } catch {
    return { status: 'unavailable' }
  }
  return {
    status: walletMnemonicHasNearFullAccess(
      { wordCount: 24, ed25519PublicKey, mlDsaPublicKey },
      listed
    )
      ? 'not-required'
      : 'required'
  }
}

function walletAccount(
  snapshot: WalletRemovalNearSnapshot,
  walletId: string,
  accountId: string
): WalletRemovalNearSnapshot['accounts'][number] | undefined {
  return snapshot.accounts.find(item => item.keyDomainId === walletId && item.id === accountId)
}

export function getWalletRemovalNearAck(
  walletId: string,
  accountId: string
): Promise<WalletRemovalNearAck> {
  return decideWalletRemovalNearAck(
    { walletId, accountId },
    {
      readSnapshot: () => readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository()),
      currentNetwork,
      listAccessKeys: listChainAccessKeys,
      deriveEd25519PublicKey: input =>
        deriveWalletPublicKey(walletId, 'near', input.chainId, input.accountIndex),
      deriveMlDsaPublicKey: input =>
        deriveWalletPublicKey(walletId, 'near-ml-dsa-65', input.chainId, input.accountIndex)
    }
  )
}

async function currentNetwork(): Promise<NearNetwork> {
  if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
  return DEFAULT_NETWORK
}

/**
 * Wallet removal still deletes attached key slots when the NEAR toggle is off.
 * The access-key page lookup reports near-disabled in that case, so this reads the list directly.
 */
async function listChainAccessKeys(
  nearAccountId: string
): Promise<readonly NearChainAccessKey[] | 'missing' | 'unavailable'> {
  if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
  const config = getNearNetworkConfig(DEFAULT_NETWORK)
  const rpc = createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  try {
    return nearChainAccessKeysFromList(await rpc.listAccessKeys(nearAccountId))
  } catch (error) {
    if (error instanceof NearRpcError && error.code === 'account-not-found') return 'missing'
    return 'unavailable'
  }
}

async function deriveWalletPublicKey(
  walletId: string,
  family: 'near' | 'near-ml-dsa-65',
  chainId: NearChainId,
  accountIndex: number
): Promise<string> {
  const binding = await credentialSession.getCredentialBinding(walletId)
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  try {
    if (family === 'near') {
      const derived = await client.execute(
        {
          operation: 'account.derive-public',
          binding,
          payload: { family, chainId, accountIndex }
        },
        value => readNearDerivedPublicAccount(value, accountIndex)
      )
      return derived.publicKey
    }
    const derived = await client.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family, chainId, accountIndex }
      },
      parseRawNearMlDsaAccessKey
    )
    if (derived.chainId !== chainId) throw new Error('NEAR ML-DSA chain is invalid')
    return derived.publicKey
  } finally {
    await client.destroy()
  }
}
