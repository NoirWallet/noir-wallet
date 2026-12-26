import { useEffect, useMemo, useState } from 'react'
import { privateKeyFooterAction } from '@/services/wallet/private-key-export'
import {
  accountNetworksClient,
  type AccountNetworkView
} from '@/services/account/account-networks-client'
import {
  exportableNetworks,
  resolveSelectedChainId,
  resolveSelectedGroup,
  type BitcoinAddressType
} from '../utils/networks'

export function useCatalog(walletId: string, accountId: string) {
  const [networks, setNetworks] = useState<readonly AccountNetworkView[]>([])
  const [hardware, setHardware] = useState(false)
  const [chainId, setChainId] = useState('')
  const [bitcoinAddressType, setBitcoinAddressType] = useState<BitcoinAddressType>('p2wpkh')
  const [loading, setLoading] = useState(true)
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false)
  const [catalogErrorMessage, setCatalogErrorMessage] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setCatalogLoadFailed(false)
    setCatalogErrorMessage(null)
    setNetworks([])
    setHardware(false)
    void accountNetworksClient
      .getCatalog()
      .then(catalog => {
        if (cancelled) return
        const account = catalog?.accounts.find(
          item => item.walletId === walletId && item.accountId === accountId
        )
        const next = exportableNetworks(account)
        setHardware(next.hardware)
        setNetworks(next.networks)
        setChainId(current => resolveSelectedChainId(next.networks, current))
      })
      .catch(reason => {
        if (!cancelled) {
          setCatalogLoadFailed(true)
          setCatalogErrorMessage(reason instanceof Error ? reason.message : null)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, walletId, loadAttempt])

  const selection = useMemo(() => resolveSelectedGroup(networks, chainId), [chainId, networks])
  const footerAction = privateKeyFooterAction({
    hardware,
    family: selection.selected?.chain.family
  })

  return {
    networks,
    hardware,
    chainId,
    setChainId,
    bitcoinAddressType,
    setBitcoinAddressType,
    loading,
    catalogLoadFailed,
    catalogErrorMessage,
    loadAttempt,
    retry: () => setLoadAttempt(value => value + 1),
    ...selection,
    footerAction
  }
}
