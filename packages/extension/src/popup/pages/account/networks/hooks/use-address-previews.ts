import { useEffect, useState } from 'react'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { useBonsaiAddress } from '@/popup/hooks/usePortfolioSnapshot'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import type { Network } from '@/types'
import { addressPreviewScope, extractAddressPreviews } from '../utils/address-previews'

export function useAddressPreviews(walletId: string, accountId: string, currentNetwork: Network) {
  const bonsai = useBonsaiAddress(walletId, accountId)
  const [addressPreviews, setAddressPreviews] = useState<
    Partial<Record<AccountNetworkFamily, string>>
  >({})
  const [addressesLoading, setAddressesLoading] = useState(false)
  const [addressRefresh, setAddressRefresh] = useState(0)
  const [previewScopeState, setPreviewScopeState] = useState<string | null>(null)
  const previewScope = addressPreviewScope(currentNetwork, walletId, accountId, addressRefresh)
  const previewReady = previewScopeState === previewScope

  useEffect(() => {
    let cancelled = false
    setPreviewScopeState(null)
    setAddressPreviews({})
    setAddressesLoading(true)
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        setAddressPreviews(extractAddressPreviews(catalog, walletId, accountId, bonsai))
        setPreviewScopeState(previewScope)
      })
      .catch(() => {
        if (!cancelled) {
          setAddressPreviews({})
          setPreviewScopeState(previewScope)
        }
      })
      .finally(() => {
        if (!cancelled) setAddressesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [walletId, accountId, currentNetwork, addressRefresh, previewScope, bonsai])

  return {
    addressPreviews: previewReady ? addressPreviews : {},
    addressesLoading: !previewReady || addressesLoading,
    refreshAddresses: () => setAddressRefresh(value => value + 1)
  }
}
