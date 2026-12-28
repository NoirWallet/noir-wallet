import type { ChainId } from '@/core/chains/domain'
import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { compareGasStationWalletOrder, supportsGasStationSigning } from '@/lib/gas-station-signing'
import type { StorageV2Snapshot } from '@/ports/repositories'
import type { Network } from '@/types'

export { supportsGasStationSigning }

export type GasStationSigner =
  | Readonly<{ kind: 'zec' }>
  | Readonly<{
      kind: 'evm'
      address: string
      chainId: ChainId
      addressIndex: number
    }>
  | Readonly<{
      kind: 'near'
      address: string
      chainId: ChainId
      accountIndex: number
    }>
  | Readonly<{
      kind: 'solana'
      address: string
      chainId: ChainId
      accountIndex: number
    }>

export type GasStationIdentityProof = Readonly<
  | {
      family: 'zec' | 'evm' | 'solana'
      address: string
      signature: string
    }
  | {
      family: 'near'
      address: string
      signature: string
      public_key: string
      nonce: string
    }
>

function gasStationSolanaChainId(network: Network): string {
  return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
}

export function resolveGasStationSignerFromSnapshot(
  snapshot: StorageV2Snapshot,
  keyDomainId: string,
  accountId: string,
  network: Network
): GasStationSigner {
  const wallet = snapshot.keyDomains.find(item => item.id === keyDomainId)
  const account = snapshot.accounts.find(
    item => item.id === accountId && item.keyDomainId === keyDomainId
  )
  if (!wallet || !account || !supportsGasStationSigning(wallet.source)) {
    throw new Error('Gas Station signing account unavailable')
  }
  if (wallet.source.kind === 'software') return { kind: 'zec' }

  if (wallet.source.kind === 'private-key' && wallet.source.chainFamily === 'near') {
    const chainId = getNearNetworkConfig(network).chainId
    const chain = snapshot.chainAccounts.find(
      item =>
        item.scope.keyDomainId === keyDomainId &&
        item.scope.accountId === accountId &&
        item.scope.chainId === chainId &&
        item.identity.kind === 'account-identifier'
    )
    if (!chain) throw new Error('NEAR Gas Station address unavailable')
    return {
      kind: 'near',
      address: chain.identity.value.toLowerCase(),
      chainId: chain.scope.chainId,
      accountIndex: account.accountIndex
    }
  }

  if (wallet.source.kind === 'private-key' && wallet.source.chainFamily === 'solana') {
    const chainId = gasStationSolanaChainId(network)
    const chain = snapshot.chainAccounts.find(
      item =>
        item.scope.keyDomainId === keyDomainId &&
        item.scope.accountId === accountId &&
        item.scope.chainId === chainId &&
        item.identity.kind === 'account-identifier'
    )
    if (!chain) throw new Error('Solana Gas Station address unavailable')
    return {
      kind: 'solana',
      address: chain.identity.value,
      chainId: chain.scope.chainId,
      accountIndex: account.accountIndex
    }
  }

  const eligible = new Set(getEvmNetworkConfigs(network).map(item => item.chainId))
  const chain = snapshot.chainAccounts.find(
    item =>
      item.scope.keyDomainId === keyDomainId &&
      item.scope.accountId === accountId &&
      eligible.has(item.scope.chainId as `eip155:${string}`) &&
      item.identity.kind === 'account-identifier'
  )
  if (!chain) throw new Error('EVM Gas Station address unavailable')
  const binding = parseEvmAccountBinding(chain, chain.scope.chainId)
  return {
    kind: 'evm',
    address: binding.address.toLowerCase(),
    chainId: chain.scope.chainId,
    addressIndex: binding.addressIndex
  }
}

export function resolveGasStationPrimaryAccountFromSnapshot(
  snapshot: StorageV2Snapshot,
  network: Network
): {
  readonly keyDomainId: string
  readonly accountId: string
} {
  const wallets = [...snapshot.keyDomains].sort((left, right) =>
    compareGasStationWalletOrder(
      { createdAt: left.createdAt, walletId: left.id },
      { createdAt: right.createdAt, walletId: right.id }
    )
  )
  for (const wallet of wallets) {
    if (!supportsGasStationSigning(wallet.source)) continue
    const account = snapshot.accounts.find(
      item => item.keyDomainId === wallet.id && item.accountIndex === 0
    )
    if (!account) continue
    try {
      resolveGasStationSignerFromSnapshot(snapshot, wallet.id, account.id, network)
      return { keyDomainId: wallet.id, accountId: account.id }
    } catch {
      continue
    }
  }
  throw new Error('Gas Station primary account unavailable')
}

export type GasStationNearEd25519Record = Readonly<{
  scheme: 'ed25519' | 'ml-dsa-65'
  publicKey: string
  signer: Readonly<{ kind: string }>
}>

/**
 * Gas Station NEAR proofs must be NEP-413 signatures from an ed25519 FullAccess key.
 * Named 24-word accounts keep that key even when ML-DSA is the account primary.
 */
export function selectGasStationNearEd25519Signer(input: {
  readonly records: readonly GasStationNearEd25519Record[]
  readonly walletEd25519PublicKey?: string
}): GasStationNearEd25519Record | null {
  const ed25519 = input.records.filter(
    record => record.scheme === 'ed25519' && record.signer.kind !== 'attached-key'
  )
  const preferred =
    ed25519.find(
      record => record.signer.kind === 'account' || record.signer.kind === 'wallet-seed'
    ) ?? ed25519[0]
  if (preferred) return preferred
  if (input.records.length === 0 && input.walletEd25519PublicKey) {
    return {
      scheme: 'ed25519',
      publicKey: input.walletEd25519PublicKey,
      signer: { kind: 'account' }
    }
  }
  if (input.records.length === 0) return null
  throw new Error('NEAR Gas Station requires an ed25519 FullAccess key')
}

export function gasStationSignerFields(proof: GasStationIdentityProof): {
  readonly signer_family: 'zec' | 'evm' | 'near' | 'solana'
  readonly signer_address: string
  readonly public_key?: string
  readonly nonce?: string
} {
  const signer_address = proof.family === 'solana' ? proof.address : proof.address.toLowerCase()
  if (proof.family === 'near') {
    return {
      signer_family: 'near',
      signer_address,
      public_key: proof.public_key,
      nonce: proof.nonce
    }
  }
  return { signer_family: proof.family, signer_address }
}
