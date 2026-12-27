import { useEffect } from 'react'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useWalletStore } from '@/store/wallet-store'
import {
  rememberGasStationNativeAccount,
  resolveGasStationAccountIdentity
} from '@/services/gas-station/account-scope'

export function useGasStationAccountScope() {
  const network = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const storeIdentity = resolveGasStationAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: null
  })
  const { activeAccount, catalog, loading, contextChanging, error, refresh } =
    useActiveAccountNetworks()
  const nativeWalletId = activeAccount?.walletId ?? null
  const nativeAccountId = activeAccount?.accountId ?? null

  useEffect(() => {
    // Keep the last catalog identity while this hook is loading so token reads
    // are not cleared by a second mount that has not received the catalog yet.
    if (!nativeWalletId || !nativeAccountId) return
    rememberGasStationNativeAccount({ walletId: nativeWalletId, accountId: nativeAccountId })
  }, [nativeAccountId, nativeWalletId])

  const identity = resolveGasStationAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount:
      nativeWalletId && nativeAccountId
        ? { walletId: nativeWalletId, accountId: nativeAccountId }
        : null
  })

  return {
    network,
    walletId: identity?.walletId ?? null,
    accountId: identity?.accountId ?? null,
    activeAccount,
    catalog,
    contextChanging,
    catalogLoading: loading,
    error,
    refresh,
    loading: !storeIdentity && (loading || contextChanging) && !identity
  }
}
