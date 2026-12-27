import { useEffect, useState } from 'react'
import { privateKeyFooterAction } from '@/services/wallet/private-key-export'
import {
  accountNetworksClient,
  type AccountNetworkView
} from '@/services/account/account-networks-client'
import { groupAccountNetworksForDisplay } from '@/services/account/account-network-presentation'

export function useCatalog(walletId: string, accountId: string) {
  const [catalogAccount, setCatalogAccount] = useState<{
    hardware: boolean
    networks: readonly AccountNetworkView[]
  }>()
  const [chainId, setChainId] = useState('')
  const [loading, setLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<{ message: string | null }>()
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setCatalogError(undefined)
    setCatalogAccount(undefined)
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const account = catalog?.accounts.find(
          item => item.walletId === walletId && item.accountId === accountId
        )
        const hardware = account?.walletSource.kind === 'hardware'
        const networks =
          account?.networks.filter(
            ({ chain: { family } }) =>
              family === 'near' ||
              (!hardware && (family === 'evm' || family === 'bitcoin' || family === 'solana'))
          ) ?? []
        setCatalogAccount({ hardware, networks })
        setChainId(current =>
          networks.some(network => network.chain.id === current)
            ? current
            : (networks[0]?.chain.id ?? '')
        )
      })
      .catch(reason => {
        if (!cancelled) {
          setCatalogError({ message: reason instanceof Error ? reason.message : null })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, walletId, loadAttempt])

  const networks = catalogAccount?.networks ?? []
  const groups = groupAccountNetworksForDisplay(networks)
  const selectedGroup = groups.find(group =>
    group.networks.some(network => network.chain.id === chainId)
  )
  const footerAction = privateKeyFooterAction({
    hardware: catalogAccount?.hardware ?? false,
    family: selectedGroup?.networks[0]?.chain.family
  })

  return {
    groups,
    selectedGroup,
    hasNear: networks.some(network => network.chain.family === 'near'),
    setChainId,
    loading,
    catalogError,
    loadAttempt,
    retry: () => setLoadAttempt(value => value + 1),
    footerAction
  }
}
