import { useEffect, useState } from 'react'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { useBonsaiAddress } from '@/popup/hooks/usePortfolioSnapshot'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import type { Network } from '@/types'
import { receivingAddresses } from '@/services/account/account-network-presentation'

export function useAddressPreviews(walletId: string, accountId: string, currentNetwork: Network) {
  const bonsai = useBonsaiAddress(walletId, accountId)
  const [previews, setPreviews] = useState<{
    scope: string
    addresses: Partial<Record<AccountNetworkFamily, string>>
  }>()
  const [addressRefresh, setAddressRefresh] = useState(0)
  const previewScope = `${currentNetwork}:${walletId}:${accountId}:${addressRefresh}`
  const previewReady = previews?.scope === previewScope

  useEffect(() => {
    let cancelled = false
    setPreviews(undefined)
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const networks = catalog?.accounts.find(
          item => item.walletId === walletId && item.accountId === accountId
        )?.networks
        const addresses: Partial<Record<AccountNetworkFamily, string>> = {}
        const zcash = networks?.find(network => network.chain.family === 'zcash')
        const zcashAddress = receivingAddresses(zcash, bonsai).addresses[0]?.value
        if (zcashAddress) addresses.zcash = zcashAddress
        for (const family of ['evm', 'near'] as const) {
          const network = networks?.find(item => item.chain.family === family)
          const address = network?.addresses.find(item => item.preferredForReceive)?.value
          if (address) addresses[family] = address
        }
        setPreviews({ scope: previewScope, addresses })
      })
      .catch(() => {
        if (!cancelled) setPreviews({ scope: previewScope, addresses: {} })
      })
    return () => {
      cancelled = true
    }
  }, [walletId, accountId, previewScope, bonsai])

  return {
    addressPreviews: previewReady ? previews.addresses : {},
    addressesLoading: !previewReady,
    refreshAddresses: () => setAddressRefresh(value => value + 1)
  }
}
