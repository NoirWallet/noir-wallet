import { useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { getAccountDisplayName } from '@/lib/format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { catalogAccountDisplayName } from '@/services/account/account-list-model'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { readDetailRoute } from '../route'
import { buildMenuItems } from '../utils/menu'
import {
  isFullCatalogAccount,
  resolveCapabilities,
  resolveCatalogAccount,
  resolveRetainedAccount,
  type AccountRemovalPhase,
  type DetailScope,
  type RetainedAccount
} from '../utils/scope'

export function useScope(removal: AccountRemovalPhase): DetailScope {
  const [searchParams] = useSearchParams()
  const { walletId, accountId } = readDetailRoute(searchParams)
  const { accountDisplayNames, wallets, currentWalletId, currentAccountId } = useWalletStore()
  const { catalog, publicCatalog, loading, refresh } = useActiveAccountNetworks()
  const retainedRef = useRef<RetainedAccount | null>(null)
  const catalogAccountRef = useRef<AccountNetworksView | undefined>(undefined)

  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  const liveRetained = wallet && account ? { wallet, account } : null
  if (liveRetained) retainedRef.current = liveRetained
  const retained = resolveRetainedAccount(
    liveRetained,
    retainedRef.current,
    walletId,
    accountId,
    removal
  )

  const liveCatalogAccount = (catalog ?? publicCatalog)?.accounts.find(
    entry => entry.walletId === walletId && entry.accountId === accountId
  )
  if (liveCatalogAccount) catalogAccountRef.current = liveCatalogAccount
  const catalogAccount = resolveCatalogAccount(
    liveCatalogAccount,
    catalogAccountRef.current,
    walletId,
    accountId,
    removal
  )

  if (retained) {
    const capabilities = resolveCapabilities({
      walletId: retained.wallet.id,
      accountId: retained.account.id,
      currentWalletId,
      currentAccountId,
      wallet: retained.wallet,
      account: retained.account
    })
    return {
      kind: 'full',
      walletId: retained.wallet.id,
      accountId: retained.account.id,
      accountName: getAccountDisplayName(
        retained.wallet.id,
        retained.account.id,
        retained.account.name,
        accountDisplayNames
      ),
      wallet: retained.wallet,
      account: retained.account,
      retained: true,
      refresh: rehydrateWalletStore,
      capabilities,
      menuItems: buildMenuItems({ wallet: retained.wallet, capabilities })
    }
  }

  if (isFullCatalogAccount(catalogAccount) && catalogAccount) {
    const capabilities = resolveCapabilities({
      walletId: catalogAccount.walletId,
      accountId: catalogAccount.accountId,
      currentWalletId,
      currentAccountId,
      catalogAccount
    })
    return {
      kind: 'full',
      walletId: catalogAccount.walletId,
      accountId: catalogAccount.accountId,
      accountName: catalogAccountDisplayName(catalogAccount, accountDisplayNames),
      catalogAccount,
      retained: false,
      refresh,
      capabilities,
      menuItems: buildMenuItems({ capabilities })
    }
  }

  return {
    kind: 'fallback',
    walletId,
    accountId,
    loading,
    account: catalogAccount
      ? {
          walletId: catalogAccount.walletId,
          accountId: catalogAccount.accountId,
          name: catalogAccountDisplayName(catalogAccount, accountDisplayNames)
        }
      : undefined
  }
}
