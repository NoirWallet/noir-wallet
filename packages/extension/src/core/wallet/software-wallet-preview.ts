import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'

export interface SoftwareWalletAddressPreview {
  readonly family: AccountNetworkFamily
  readonly chainId: string
  readonly address: string
}

export type SoftwareWalletProvisioningMode = 'create' | 'import'

export interface AddSoftwareWalletInput {
  readonly mode: SoftwareWalletProvisioningMode
  readonly mnemonic: string
  readonly accountName: string
  readonly birthdayHeight?: number
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
}

export interface AddSoftwareWalletResult {
  readonly walletId: string
  readonly credentialStatus: string
  readonly nearCreateRoute: 'named' | 'congratulations'
  readonly reimportedAccountId?: string
}

export interface ProvisionPrimarySoftwareWalletInput {
  readonly mode: SoftwareWalletProvisioningMode
  readonly mnemonic: string
  readonly password: string
  readonly accountName: string
  readonly birthdayHeight?: number
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
}

export type MatchedSoftwareWallet = {
  readonly walletId: string
  readonly walletName: string
}

export type MatchingSoftwareWallet = MatchedSoftwareWallet & {
  readonly nearAccountId: string | null
}

export type SoftwareWalletAddressPreviewResult = {
  readonly status: 'ready'
  readonly addresses: readonly SoftwareWalletAddressPreview[]
  readonly matchingWallet: MatchingSoftwareWallet | null
}
