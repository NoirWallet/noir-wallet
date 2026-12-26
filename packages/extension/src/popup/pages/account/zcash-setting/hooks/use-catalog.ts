import { useEffect, useState } from 'react'
import type { MessageKey } from '@/i18n'
import {
  accountNetworksClient,
  type AccountNetworkView
} from '@/services/account/account-networks-client'
import { resolveZcashCatalog } from '../utils/catalog'

export function useCatalog(walletId: string, accountId: string) {
  const [network, setNetwork] = useState<AccountNetworkView | null>(null)
  const [addressLoading, setAddressLoading] = useState(true)
  const [addressError, setAddressError] = useState<MessageKey | null>(null)
  const [activeAccount, setActiveAccount] = useState(false)
  const [canRotateShielded, setCanRotateShielded] = useState(false)

  useEffect(() => {
    let cancelled = false
    setNetwork(null)
    setAddressError(null)
    setActiveAccount(false)
    setCanRotateShielded(false)
    setAddressLoading(true)

    accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const resolved = resolveZcashCatalog(catalog, walletId, accountId)
        if (!resolved.ok) {
          setAddressError(resolved.error)
          return
        }
        setNetwork(resolved.network)
        setActiveAccount(resolved.active)
        setCanRotateShielded(resolved.canRotateShielded)
      })
      .catch(() => {
        if (!cancelled) setAddressError('networks.addressesFailed')
      })
      .finally(() => {
        if (!cancelled) setAddressLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [walletId, accountId])

  return {
    network,
    setNetwork,
    addressLoading,
    addressError,
    activeAccount,
    canRotateShielded
  }
}
