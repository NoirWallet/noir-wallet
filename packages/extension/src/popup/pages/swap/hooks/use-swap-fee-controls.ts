import { useEffect } from 'react'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { previewFeeZats, selectDepositFee } from '@/core/zcash/fee-policy'
import { ZEC_DECIMALS } from '@/config/wallet'
import { useSettingsStore } from '@/store/settings-store'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { swapFormEvmTierMaximumFeeWei } from '@/popup/services/swap-form-network-fee'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>

export function useSwapFeeControls(publicSwap: PublicSwap | null, privateSwap: PrivateSwap | null) {
  const patch = useSwapPageStore(state => state.patch)
  const domain = useSwapPageStore(state => state.domain)
  const isZecSource = useSwapPageStore(state => state.isZecSource)
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const feeEstimate = domain === 'shield' ? privateSwap?.feeEstimate : publicSwap?.feeEstimate
  const formFee = publicSwap?.formFee

  useEffect(() => {
    if (isZecSource && feeEstimate) {
      const selected = selectDepositFee(feeEstimate, feeTier)
      const feeZats =
        selected.feeZats ?? previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier] ?? null)
      patch({
        networkFee: formatBaseUnitDecimalAmount(String(feeZats), ZEC_DECIMALS),
        sourceNetworkFee: {
          amount: formatBaseUnitDecimalAmount(String(feeZats), ZEC_DECIMALS),
          symbol: 'ZEC'
        },
        feeUnavailable: !selected.ready,
        feeError: feeEstimate.error,
        feeByTier: feeEstimate.feeByTier,
        feeLoadingByTier: feeEstimate.loadingByTier,
        feeFastAvailable: feeEstimate.fastAvailable,
        feeFamily: 'zcash',
        feeIsApproximate:
          !feeEstimate.loading &&
          feeEstimate.feeByTier.standard === null &&
          feeEstimate.feeByTier.fast === null,
        gasFeeDetails: null,
        gasDisplayTierFeeWei: null
      })
      return
    }
    if (formFee?.evm) {
      patch({
        networkFee: `${formFee.evm.amount} ${formFee.evm.symbol}`,
        sourceNetworkFee: { amount: formFee.evm.amount, symbol: formFee.evm.symbol },
        feeUnavailable: !formFee.ready,
        feeError: Boolean(formFee.error),
        feeFamily: 'evm',
        feeIsApproximate: false,
        gasFeeDetails: formFee.evm.feeEstimate,
        gasFeeAmountRaw: formFee.evm.amountRaw,
        gasDisplayTierFeeWei: swapFormEvmTierMaximumFeeWei(formFee.evm) ?? null,
        gasFeeLoading: formFee.loading,
        gasFeeSelection: formFee.evm.feeSelection
      })
      return
    }
    if (formFee?.bitcoin) {
      patch({
        networkFee: `${formFee.bitcoin.amount} ${formFee.bitcoin.symbol}`,
        sourceNetworkFee: { amount: formFee.bitcoin.amount, symbol: formFee.bitcoin.symbol },
        feeUnavailable: !formFee.ready,
        feeError: Boolean(formFee.error),
        feeFamily: 'bitcoin',
        feeIsApproximate: false,
        gasFeeDetails: null,
        gasDisplayTierFeeWei: null,
        gasFeeLoading: formFee.loading
      })
      return
    }
    if (formFee?.near) {
      patch({
        networkFee: `${formFee.near.amount} ${formFee.near.symbol}`,
        sourceNetworkFee: { amount: formFee.near.amount, symbol: formFee.near.symbol },
        feeUnavailable: !formFee.ready,
        feeError: Boolean(formFee.error),
        feeFamily: 'near',
        feeIsApproximate: false,
        gasFeeDetails: null,
        gasFeeAmountRaw: formFee.near.amountRaw,
        gasDisplayTierFeeWei: null,
        gasFeeLoading: formFee.loading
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
      feeFamily: null,
      feeIsApproximate: false,
      gasFeeDetails: null,
      gasDisplayTierFeeWei: null
    })
  }, [domain, feeEstimate, feeTier, formFee, isZecSource, patch])
}
