import { useEffect } from 'react'
import { previewDepositFee } from '@/services/swap/quote-payment'
import { useSettingsStore } from '@/store/settings-store'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { swapFormEvmTierMaximumFeeWei } from '@/services/swap/swap-network-fee'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>

export function useSwapFeeControls(publicSwap: PublicSwap | null, privateSwap: PrivateSwap | null) {
  const patch = useSwapWorkflowState(state => state.patch)
  const domain = useSwapWorkflowState(state => state.domain)
  const isZecSource = useSwapWorkflowState(state => state.isZecSource)
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const feeEstimate = domain === 'shield' ? privateSwap?.feeEstimate : publicSwap?.feeEstimate
  const formFee = publicSwap?.formFee

  useEffect(() => {
    if (isZecSource && feeEstimate) {
      const { selected, amount, symbol } = previewDepositFee(feeTier, feeEstimate)
      patch({
        networkFee: amount,
        sourceNetworkFee: { amount, symbol },
        feeUnavailable: !selected.ready,
        feeError: feeEstimate.error,
        feeByTier: feeEstimate.feeByTier,
        feeLoadingByTier: feeEstimate.loadingByTier,
        feeFastAvailable: feeEstimate.fastAvailable,
        feeIsApproximate:
          !feeEstimate.loading &&
          feeEstimate.feeByTier.standard === null &&
          feeEstimate.feeByTier.fast === null,
        gasFeeDetails: null,
        gasDisplayTierFeeWei: null
      })
      return
    }
    if (formFee?.preview) {
      const { amount, symbol } = formFee.preview
      const gas = formFee.preview.kind === 'gas' ? formFee.preview : null
      patch({
        networkFee: `${amount} ${symbol}`,
        sourceNetworkFee: { amount, symbol },
        feeUnavailable: !formFee.ready,
        feeError: Boolean(formFee.error),
        feeIsApproximate: false,
        gasFeeDetails: gas?.feeEstimate ?? null,
        gasDisplayTierFeeWei: gas ? (swapFormEvmTierMaximumFeeWei(gas) ?? null) : null
      })
      return
    }
    if (domain === 'shield' && !isZecSource) return
    patch({
      networkFee: undefined,
      sourceNetworkFee: null,
      feeUnavailable: false,
      feeError: false,
      feeByTier: null,
      feeLoadingByTier: null,
      feeFastAvailable: false,
      feeIsApproximate: false,
      gasFeeDetails: null,
      gasDisplayTierFeeWei: null
    })
  }, [domain, feeEstimate, feeTier, formFee, isZecSource, patch])
}
