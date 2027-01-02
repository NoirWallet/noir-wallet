import { useZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { useZcashBalances } from '@/popup/hooks/usePortfolioSnapshot'
import {
  buildVisibleAccountList,
  resolveAccountPortfolioValue
} from '@/services/account/account-list-model'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import { useAccountDataStore } from '@/store/account-data-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { catalogNetworksByAccount } from '../utils/catalog'

export function useVisibleList(networkCatalog: AccountNetworksCatalogView | null) {
  const { wallets, accountDisplayNames, currentNetwork } = useWalletStore()
  const zecPrice = useZcashUsdPrice(currentNetwork)
  const portfolioValues = useAccountDataStore(state => state.portfolioValues)
  const zcashBalances = useZcashBalances()
  const importedAccountPreferences = useSettingsStore(state => state.importedAccountPreferences)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)

  const visible = buildVisibleAccountList({
    importedAccountPreferences,
    wallets,
    accountDisplayNames,
    nativeAccounts: networkCatalog?.accounts ?? [],
    searchQuery: ''
  })

  return {
    wallets,
    balancesHidden,
    ...visible,
    catalogNetworksByAccount: catalogNetworksByAccount(networkCatalog?.accounts ?? []),
    portfolioValueFor: (walletId: string, accountId: string) =>
      resolveAccountPortfolioValue(
        walletId,
        accountId,
        currentNetwork,
        portfolioValues,
        zcashBalances,
        zecPrice
      )
  }
}
