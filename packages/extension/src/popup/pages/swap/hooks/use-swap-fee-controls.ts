import { useEffect } from 'react'
import { previewDepositFee } from '@/services/swap/quote-payment'
import { useSettingsStore } from '@/store/settings-store'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'
import { signingNetworkFee } from '@/services/swap/swap-fee-workflow'
import { useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>

export function useSwapFeeControls(publicSwap: PublicSwap | null, privateSwap: PrivateSwap | null) {
  const patch = useSwapWorkflowState(state => state.patch)
  const domain = useSwapWorkflowState(state => state.domain)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const isZecSource = useSwapWorkflowState(state => state.isZecSource)
  const preparedTransfer = useSwapWorkflowState(state => state.preparedTransfer)
  const signingReview = useSwapWorkflowState(state => state.signingReview)
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const feeEstimate = domain === 'shield' ? privateSwap?.feeEstimate : publicSwap?.feeEstimate
  const source = publicSwap?.walletOwnedSource ?? null

  useEffect(() => {
    if (isZecSource && feeEstimate) {
      const { selected, amount, symbol } = previewDepositFee(feeTier, feeEstimate)
      patch({
        sourceNetworkFee: { amount, symbol },
        feeUnavailable: !selected.ready,
        feeLoading: feeEstimate.loading,
        feeError: feeEstimate.error,
        feeByTier: feeEstimate.feeByTier,
        feeLoadingByTier: feeEstimate.loadingByTier,
        feeFastAvailable: feeEstimate.fastAvailable
      })
      return
    }
    const reviewFee =
      viewStep === 'input'
        ? null
        : (getPreparedSwapNetworkFee(preparedTransfer) ?? signingNetworkFee(signingReview, source))
    if (reviewFee) {
      patch({
        sourceNetworkFee: reviewFee,
        feeUnavailable: false,
        feeLoading: false,
        feeError: false
      })
      return
    }
    // A submitted approval releases its prepared transfer; keep the fee the user reviewed.
    if (viewStep !== 'input') return
    patch({
      sourceNetworkFee: null,
      feeUnavailable: false,
      feeLoading: false,
      feeError: false,
      feeByTier: null,
      feeLoadingByTier: null,
      feeFastAvailable: false
    })
  }, [
    domain,
    feeEstimate,
    feeTier,
    isZecSource,
    patch,
    preparedTransfer,
    signingReview,
    source,
    viewStep
  ])
}
