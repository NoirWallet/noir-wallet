import type { ChainId } from '@/core/chains/domain'
import type { KeyDomainSource } from '@/core/keyring/domain'
import { getEvmNetworkConfigs } from '@/config/networks'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import type { StorageV2Snapshot } from '@/ports/repositories'
import type { Network } from '@/types'

export type GasStationSigner =
  | Readonly<{ kind: 'zec' }>
  | Readonly<{
      kind: 'evm'
      address: string
      chainId: ChainId
      addressIndex: number
    }>

export type GasStationIdentityProof = Readonly<{
  family: 'zec' | 'evm'
  address: string
  signature: string
}>

export function supportsGasStationSigning(source: KeyDomainSource | undefined): boolean {
  return (
    source?.kind === 'software' ||
    (source?.kind === 'private-key' && source.chainFamily === 'eip155')
  )
}

export function resolveGasStationPrimaryAccountFromSnapshot(snapshot: StorageV2Snapshot): {
  readonly keyDomainId: string
  readonly accountId: string
} {
  const keyDomainId = snapshot.manifest.mainKeyDomainId
  const account = snapshot.accounts.find(
    item => item.keyDomainId === keyDomainId && item.accountIndex === 0
  )
  if (!keyDomainId || !account) throw new Error('Gas Station primary account unavailable')
  return { keyDomainId, accountId: account.id }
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

export function gasStationSignerFields(proof: GasStationIdentityProof): {
  readonly signer_family?: 'evm'
  readonly signer_address?: string
} {
  return proof.family === 'evm' ? { signer_family: 'evm', signer_address: proof.address } : {}
}
