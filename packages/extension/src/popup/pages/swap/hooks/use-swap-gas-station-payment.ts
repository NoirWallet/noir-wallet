import { useEffect } from 'react'
import { useGasStationPayment } from '@/popup/pages/gas-station/gas-panel'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'

export function useSwapGasStationPayment() {
  const gasStationSupported = useSwapWorkflowState(state => state.gasStationSupported)
  const gasChainId = useSwapWorkflowState(state => state.gasChainId)
  const quote = useSwapWorkflowState(state => state.quote)
  const quoteKey = useSwapWorkflowState(state => state.quoteKey)
  const domain = useSwapWorkflowState(state => state.domain)
  const confidentialIntentKey = useSwapWorkflowState(state => state.confidentialIntentKey)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const patch = useSwapWorkflowState(state => state.patch)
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
