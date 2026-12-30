import type { ChainId } from '@/core/chains/domain'
import {
  nearAccessKeySignerCanSign,
  sameNearChainPublicKey,
  type NearAccessKeySigner,
  type NearChainAccessKey
} from '@/core/chains/near/access-keys'
import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { GasStationBindingFailure } from '@/lib/gas-station-binding-failure'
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

export type GasStationNearWalletKey = Readonly<{
  scheme: 'ed25519' | 'ml-dsa-65'
  publicKey: string
  signer: NearAccessKeySigner
}>

/**
 * Gas Station NEAR proofs must use a FullAccess key the wallet can sign with.
 * Callers pass the complete on-chain key list and the complete wallet key list.
 */
export function selectGasStationNearSigner(input: {
  readonly chainKeys: readonly NearChainAccessKey[]
  readonly walletKeys: readonly GasStationNearWalletKey[]
  readonly primaryPublicKey?: string | null
}): GasStationNearWalletKey {
  const usable = input.walletKeys.filter(walletKey => {
    if (!nearAccessKeySignerCanSign(walletKey.signer)) return false
    return input.chainKeys.some(
      chainKey =>
        chainKey.permission === 'full-access' &&
        sameNearChainPublicKey(chainKey.publicKey, walletKey.publicKey)
    )
  })
  if (usable.length === 0) {
    throw new GasStationBindingFailure(
      'near-key-unavailable',
      'NEAR Gas Station requires a FullAccess key'
    )
  }
  if (input.primaryPublicKey) {
    const primary = usable.find(key =>
      sameNearChainPublicKey(input.primaryPublicKey as string, key.publicKey)
    )
    if (primary) return primary
  }
  return (
    usable.find(key => key.signer.kind === 'account' || key.signer.kind === 'wallet-seed') ??
    usable[0]
  )
}

export function gasStationNearWalletKeys(input: {
  readonly records: readonly {
    readonly scheme: 'ed25519' | 'ml-dsa-65'
    readonly publicKey: string
    readonly signer: NearAccessKeySigner
  }[]
  readonly walletEd25519PublicKey?: string
  readonly walletMlDsaPublicKey?: string
}): readonly GasStationNearWalletKey[] {
  const keys: GasStationNearWalletKey[] = input.records.map(record =>
    Object.freeze({
      scheme: record.scheme,
      publicKey: record.publicKey,
      signer: record.signer
    })
  )
  if (
    input.walletEd25519PublicKey &&
    !keys.some(key => sameNearChainPublicKey(key.publicKey, input.walletEd25519PublicKey as string))
  ) {
    keys.push(
      Object.freeze({
        scheme: 'ed25519',
        publicKey: input.walletEd25519PublicKey,
        signer: Object.freeze({ kind: 'account' as const })
      })
    )
  }
  if (
    input.walletMlDsaPublicKey &&
    !keys.some(key => sameNearChainPublicKey(key.publicKey, input.walletMlDsaPublicKey as string))
  ) {
    keys.push(
      Object.freeze({
        scheme: 'ml-dsa-65',
        publicKey: input.walletMlDsaPublicKey,
        signer: Object.freeze({ kind: 'account' as const })
      })
    )
  }
  return Object.freeze(keys)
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
