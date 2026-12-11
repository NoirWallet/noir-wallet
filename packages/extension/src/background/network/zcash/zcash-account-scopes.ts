import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { type AccountScope } from '@/core/wallet/account-scope'
import { useWalletStore } from '@/store/wallet-store'

export function getZcashAccountScopes(): AccountScope[] {
  const { wallets, currentNetwork } = useWalletStore.getState()
  return wallets.flatMap(wallet =>
    wallet.accounts
      .filter(account => isAccountNetworkEnabled(account, currentNetwork, 'zcash'))
      .map(account => ({
        accountKey: `${currentNetwork}_${wallet.id}_${account.id}`,
        walletId: wallet.id,
        accountId: account.id
      }))
  )
}
