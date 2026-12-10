import type { AccountId } from '@/core/accounts/domain'
import type { ChainDefinition } from '@/core/chains/registry'
import type { HardwareCredentialMetadata, KeyDomainId } from '@/core/keyring/domain'
import type { StorageV2GenerationId } from '@/ports/repositories'

export interface AccountNetworkAddressView {
  readonly value: string
  readonly scheme: string
  readonly privacy: 'transparent' | 'shielded' | 'mixed'
  readonly preferredForReceive: boolean
}

export interface AccountNetworkView {
  readonly chain: ChainDefinition
  readonly addresses: readonly AccountNetworkAddressView[]
  readonly accountDerivationPath?: string
  readonly privateExecutionAddress?: string
}

export interface AccountNetworksView {
  readonly walletId: KeyDomainId
  readonly walletDisplayName: string
  readonly walletCreatedAt?: number
  readonly walletSource:
    | Readonly<{ readonly kind: 'software' }>
    | Readonly<{
        readonly kind: 'private-key'
        readonly chainFamily: 'eip155' | 'bip122' | 'solana' | 'near'
        readonly bitcoinNetwork?: 'mainnet' | 'testnet'
      }>
    | Readonly<{ readonly kind: 'hardware'; readonly hardware: HardwareCredentialMetadata }>
  readonly accountId: AccountId
  readonly accountDisplayName: string
  readonly accountIndex: number
  readonly active: boolean
  readonly networks: readonly AccountNetworkView[]
}

export interface AccountNetworksCatalogView {
  readonly generationId: StorageV2GenerationId
  readonly accounts: readonly AccountNetworksView[]
}
