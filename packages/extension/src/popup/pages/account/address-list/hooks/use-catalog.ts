import { useEffect, useRef, useState } from 'react'
import {
  accountNetworksClient,
  getIncognito,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { useWalletStore } from '@/store/wallet-store'
import type { ReadyAddressListScope } from '../utils/scope'

export type AddressCatalogError = 'noEnabledNetworkAddresses' | 'loadAccountAddressesFailed'

export function useCatalog(scope: ReadyAddressListScope, resetActions: () => void) {
  const { walletId, accountId, network } = scope
  const currentShieldedAddress = useWalletStore(
    state => state.getAccount(walletId, accountId)?.networkAddresses?.[network]?.shielded
  )
  const [catalogAccount, setCatalogAccount] = useState<AccountNetworksView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<AddressCatalogError | null>(null)
  const [canRetry, setCanRetry] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const resetActionsRef = useRef(resetActions)
  resetActionsRef.current = resetActions

  const reload = () => setLoadAttempt(value => value + 1)

  useEffect(() => {
    let cancelled = false
    setCatalogAccount(null)
    resetActionsRef.current()
    setError(null)
    setCanRetry(false)
    setLoading(true)

    void (async () => {
      try {
        const catalog = await accountNetworksClient.getCatalog()
        if (cancelled) return
        const entry = catalog?.accounts.find(
          candidate => candidate.walletId === walletId && candidate.accountId === accountId
        )
        if (!entry || entry.networks.length === 0) {
          setError('noEnabledNetworkAddresses')
          return
        }
        setCatalogAccount(entry)
      } catch {
        if (!cancelled) {
          setError('loadAccountAddressesFailed')
          setCanRetry(true)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [walletId, accountId, currentShieldedAddress, loadAttempt])

  return {
    catalogAccount,
    loading,
    error,
    canRetry,
    reload,
    incognito: getIncognito(catalogAccount, network)
  }
}
