import { shouldSkipAccountListSwitch } from '@/popup/pages/account/list/utils/account-switch'
import { useNavigate } from '@/popup/provider/Router'
import type { AccountSwitchProps, AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import { useWalletStore } from '@/store/wallet-store'

export function useSwitchAccount(
  onSwitchAccount: AccountSwitchProps['onSwitchAccount'],
  networkCatalog: AccountNetworksCatalogView | null
) {
  const { replace } = useNavigate()

  return (target: AccountSwitchTarget) => {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    if (
      shouldSkipAccountListSwitch({
        currentWalletId,
        currentAccountId,
        catalogActive: networkCatalog?.accounts.find(account => account.active) ?? null,
        target
      })
    ) {
      replace('/')
      return
    }

    onSwitchAccount(target, networkCatalog)
  }
}
