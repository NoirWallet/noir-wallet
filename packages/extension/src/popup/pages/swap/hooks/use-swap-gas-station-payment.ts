import { useEffect } from 'react'
import { useGasStationPayment } from '@/popup/pages/gas-station/gas-panel'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'

export function useSwapGasStationPayment() {
  const gasStationSupported = useSwapPageStore(state => state.gasStationSupported)
  const gasChainId = useSwapPageStore(state => state.gasChainId)
  const quote = useSwapPageStore(state => state.quote)
  const quoteKey = useSwapPageStore(state => state.quoteKey)
  const domain = useSwapPageStore(state => state.domain)
  const confidentialIntentKey = useSwapPageStore(state => state.confidentialIntentKey)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const patch = useSwapPageStore(state => state.patch)
  const gas = useGasStationPayment({
    active: gasStationSupported && (viewStep === 'input' || viewStep === 'review'),
    intentKey: domain === 'shield' ? confidentialIntentKey : (quote?.quoteHandle ?? quoteKey ?? ''),
    chainId: gasChainId
  })

  useEffect(() => {
    patch({ gasPayer: gas.payer })
  }, [gas.payer, patch])

  return gas
}
