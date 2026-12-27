import { useEffect, useState } from 'react'
import {
  accountNetworksClient,
  getIncognito,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { useWalletStore } from '@/store/wallet-store'
import type { ReadyAddressListScope } from './use-scope'

type AddressCatalogError = 'noEnabledNetworkAddresses' | 'loadAccountAddressesFailed'

export function useCatalog(scope: ReadyAddressListScope, resetActions: () => void) {
  const { walletId, accountId, network } = scope
  const currentShieldedAddress = useWalletStore(
    state => state.getAccount(walletId, accountId)?.networkAddresses?.[network]?.shielded
  )
  const [result, setResult] = useState<AccountNetworksView | AddressCatalogError>()
  const [loadAttempt, setLoadAttempt] = useState(0)

  const reload = () => setLoadAttempt(value => value + 1)

  useEffect(() => {
    let cancelled = false
    setResult(undefined)
    resetActions()

    void (async () => {
      try {
        const catalog = await accountNetworksClient.getCatalog()
        if (cancelled) return
        const entry = catalog?.accounts.find(
          candidate => candidate.walletId === walletId && candidate.accountId === accountId
        )
        setResult(entry?.networks.length ? entry : 'noEnabledNetworkAddresses')
      } catch {
        if (!cancelled) setResult('loadAccountAddressesFailed')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [walletId, accountId, currentShieldedAddress, loadAttempt, resetActions])

  const catalogAccount = typeof result === 'object' ? result : null
  return {
    catalogAccount,
    loading: result === undefined,
    error: typeof result === 'string' ? result : null,
    reload,
    incognito: getIncognito(catalogAccount, network)
  }
}
