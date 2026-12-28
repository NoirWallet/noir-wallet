import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import {
  isAccountNetworkEnabled,
  supportsZcashViewingKeyExport
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { AccountData, WalletItem } from '@/types'
import type { AccountNetworksView } from '@/services/account/account-networks-client'

export type RetainedAccount = { wallet: WalletItem; account: AccountData }

export function resolveCapabilities(
  retained?: RetainedAccount,
  source?: AccountNetworksView['walletSource']
) {
  const { wallet, account } = retained ?? {}
  const hardware = source?.kind === 'hardware' ? source.hardware : null
  const isHardwareWallet = isZcashHardwareKeySource(wallet?.keySource) || hardware != null
  const vendor = wallet?.keySource ?? hardware?.vendor

  return {
    isHardwareWallet,
    isLedgerWallet: vendor === 'ledger',
    hasSeedPhrase: Boolean(wallet && !isHardwareWallet && wallet.keySource !== 'private-key'),
    zcashEnabled: Boolean(account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')),
    canExportViewingKey: Boolean(
      wallet && account && supportsZcashViewingKeyExport(wallet, account, DEFAULT_NETWORK)
    )
  }
}
