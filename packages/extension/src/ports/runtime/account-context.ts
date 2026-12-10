import type { Account, AccountId, ChainAccount } from '@/core/accounts/domain'
import type {
  HardwareCredentialMetadata,
  KeyDomainId,
  KeyDomainSource
} from '@/core/keyring/domain'
import type { StorageV2GenerationId, StorageV2ReadRepository } from '@/ports/repositories'

export interface AccountNetworkAddressSummary {
  readonly value: string
  readonly scheme: string
  readonly privacy: 'transparent' | 'shielded' | 'mixed'
  readonly preferredForReceive: boolean
}

export interface AccountNetworkSummary {
  readonly chainId: string
  readonly addresses: readonly AccountNetworkAddressSummary[]
  readonly accountDerivationPath?: string
  readonly privateExecutionAddress?: string
}

export interface AccountNetworksSummary {
  readonly walletId: KeyDomainId
  readonly walletDisplayName: string
  readonly walletCreatedAt: number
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
  readonly networks: readonly AccountNetworkSummary[]
}

export interface AccountNetworksCatalog {
  readonly generationId: StorageV2GenerationId
  readonly accounts: readonly AccountNetworksSummary[]
}

export interface ActiveTransferContext {
  readonly chainAccount: ChainAccount
  readonly accountIndex: Account['accountIndex']
  readonly keyDomainSource: KeyDomainSource
}

export interface ActiveNearTransferContext extends ActiveTransferContext {
  readonly publicKey: string
}

export type ActiveSolanaTransferContext = ActiveTransferContext

export type TransferContextRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

export interface AccountContextPorts {
  runActiveOperation<T>(operation: () => Promise<T>): Promise<T>
  loadActiveNearTransferContext(
    repository: TransferContextRepository,
    chainId: string
  ): Promise<ActiveNearTransferContext | null>
  loadActiveSolanaTransferContext(
    repository: TransferContextRepository,
    chainId: string
  ): Promise<ActiveSolanaTransferContext | null>
}
