import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'

export interface SoftwareWalletAddressPreview {
  readonly family: AccountNetworkFamily
  readonly chainId: string
  readonly address: string
}
