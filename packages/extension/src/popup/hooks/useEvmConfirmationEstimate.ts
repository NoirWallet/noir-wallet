import { getChainAdapter } from '@/services/chains'
import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { type EvmConfirmationEstimate } from '@/services/chains/evm/evm-wallet-client'
import { formatConfirmationTime } from '@/services/send/confirmation-time-format'

const evmAdapter = getChainAdapter('evm')

const fallbackSecondsByChain: Readonly<Record<string, number>> = Object.freeze({
  'eip155:1': 30,
  'eip155:56': 5,
  'eip155:42161': 5,
  'eip155:8453': 5,
  'eip155:10': 10,
  'eip155:137': 10,
  'eip155:43114': 5,
  'eip155:143': 5,
  'eip155:100': 15,
  'eip155:9745': 10,
  'eip155:196': 5,
  'eip155:80094': 10,
  'eip155:11155111': 30,
  'eip155:97': 5,
  'eip155:421614': 5,
  'eip155:84532': 5,
  'eip155:11155420': 10,
  'eip155:80002': 10,
  'eip155:43113': 5
})

export function useEvmConfirmationEstimate({
  enabled,
  fallbackEnabled = enabled,
  requestKey,
  chainId,
  feeEstimate
}: {
  readonly enabled: boolean
  readonly fallbackEnabled?: boolean
  readonly requestKey: string
  readonly chainId: string
  readonly feeEstimate: {
    readonly chainId: string
    readonly maxFeePerGasWei: string | null
    readonly maxPriorityFeePerGasWei: string | null
  } | null
}): string {
  const estimateChainId = feeEstimate?.chainId
  const maxFeePerGasWei = feeEstimate?.maxFeePerGasWei
  const maxPriorityFeePerGasWei = feeEstimate?.maxPriorityFeePerGasWei
  const key = JSON.stringify([
    requestKey,
    estimateChainId,
    maxFeePerGasWei,
    maxPriorityFeePerGasWei
  ])
  const { t } = useTranslation()
  const [state, setState] = useState<{
    key: string
    estimate: EvmConfirmationEstimate | null
  } | null>(null)
  const fallbackSeconds = fallbackSecondsByChain[chainId]

  useEffect(() => {
    let active = true
    setState(null)
    if (!enabled || !estimateChainId || !maxFeePerGasWei || !maxPriorityFeePerGasWei) return

    const refresh = async () => {
      try {
        const estimate = await evmAdapter.transaction.getConfirmationEstimate({
          chainId: estimateChainId,
          maxFeePerGasWei,
          maxPriorityFeePerGasWei
        })
        if (active) setState({ key, estimate })
      } catch {
        if (active) setState(null)
      }
    }
    void refresh()
    return () => {
      active = false
    }
  }, [enabled, key, estimateChainId, maxFeePerGasWei, maxPriorityFeePerGasWei])

  if (!fallbackEnabled) return '—'
  if (enabled && state?.key === key) {
    const time = formatConfirmationTime(state.estimate, t)
    if (time !== '—') return time
  }
  return fallbackSeconds
    ? formatConfirmationTime(
        { minimumSeconds: fallbackSeconds, maximumSeconds: fallbackSeconds },
        t
      )
    : '—'
}
