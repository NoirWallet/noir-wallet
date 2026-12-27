import { useEffect, useState } from 'react'
import { supportsZcashBirthdayBackup } from '@/core/wallet/account-network-selection'
import type { MessageKey } from '@/i18n'
import {
  accountNetworksClient,
  type AccountNetworkView,
  type AccountNetworksView
} from '@/services/account/account-networks-client'

export function useCatalog(walletId: string, accountId: string) {
  const [network, setNetwork] = useState<AccountNetworkView | null>(null)
  const [addressLoading, setAddressLoading] = useState(true)
  const [addressError, setAddressError] = useState<MessageKey | null>(null)
  const [entry, setEntry] = useState<AccountNetworksView>()

  useEffect(() => {
    let cancelled = false
    setNetwork(null)
    setAddressError(null)
    setEntry(undefined)
    setAddressLoading(true)

    accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const account = catalog?.accounts.find(
          candidate => candidate.walletId === walletId && candidate.accountId === accountId
        )
        const zcash = account?.networks.find(candidate => candidate.chain.family === 'zcash')
        if (!zcash) {
          setAddressError('networks.zcashUnavailable')
          return
        }
        setNetwork(zcash)
        setEntry(account)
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

  const source = entry?.walletSource
  return {
    network,
    updateShieldedAddress: (value: string) => {
      setNetwork(
        current =>
          current && {
            ...current,
            addresses: current.addresses.map(address =>
              address.privacy === 'shielded' ? { ...address, value } : address
            )
          }
      )
    },
    addressLoading,
    addressError,
    activeAccount: entry?.active ?? false,
    supportsBirthdayBackup: supportsZcashBirthdayBackup(entry),
    canRotateShielded:
      source?.kind === 'software' ||
      (source?.kind === 'hardware' && source.hardware.capabilities.includes('zcash'))
  }
}
