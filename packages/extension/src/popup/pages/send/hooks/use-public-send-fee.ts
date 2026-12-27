import { useState } from 'react'
import { ZEC_DECIMALS } from '@/config/wallet'
import { previewFeeZats, selectDepositFee } from '@/core/zcash/fee-policy'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { useTranslation } from '@/i18n'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useSwapFormNetworkFee } from '@/popup/hooks/useSwapFormNetworkFee'
import {
  resolveGasPayerBalanceNotice,
  swapFormStationPaysGas,
  useGasStationFormFeeBalance
} from '@/popup/pages/gas-station/gas-panel'
import type { useLockedQuoteFlow } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-flow'
import { getNearBatchNetworkFee, getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'
import { quotedDebitRaw } from '@/services/confidential/near-confidential-send'
import { useSettingsStore } from '@/store/settings-store'

export function usePublicSendFee(
  flow: ReturnType<typeof useLockedQuoteFlow>,
  purpose: 'public-cross-chain-send' | 'public-private-send' | null,
  confidentiality?: 'basic',
  initialSelection?: EvmFeeSelection | null
) {
  const savedFeeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const setSavedFeeTier = useSettingsStore(state => state.setFeeTier)
  const [feeTier, setFeeTier] = useState(
    initialSelection?.kind === 'tier' ? initialSelection.tier : savedFeeTier
  )
  const [formFeeEdit, setFormFeeEdit] = useState<Readonly<{
    approval: boolean
    selection: EvmFeeSelection
  }> | null>(
    initialSelection && initialSelection.kind !== 'tier'
      ? { approval: false, selection: initialSelection }
      : null
  )
  const selectFormFee = (selection: EvmFeeSelection) => {
    if (selection.kind === 'tier') {
      setFeeTier(selection.tier)
      setFormFeeEdit(null)
      if (selection.tier !== 'low') setSavedFeeTier(selection.tier)
    } else {
      setFormFeeEdit({ approval: Boolean(flow.readState().pendingApproval), selection })
    }
  }
  const { state, swap, walletOwnedSource, liveQuoteRequest, feeEstimate } = flow
  const formFee = useSwapFormNetworkFee({
    purpose,
    quote: state.quote,
    quoteKey: state.quoteKey,
    liveQuoteKey: liveQuoteRequest?.key ?? null,
    swapType: liveQuoteRequest?.request.swapType,
    requestedAmount: liveQuoteRequest?.amount,
    tokenIn: state.tokenIn,
    tokenOut: state.tokenOut,
    portfolio: flow.portfolio,
    walletOwnedSource,
    isZecSource: swap.isZecSource,
    executionMode: 'main',
    feeTier,
    customFee: formFeeEdit,
    stationPaysGas: swapFormStationPaysGas({
      supported: flow.gasStationSupported,
      payer: flow.gas.payer
    }),
    gasStationCatalogLoading: flow.gasStationCatalogLoading,
    capabilities: flow.sourceCapabilities,
    confidentiality,
    setDepositAddress: swap.setDepositAddress
  })
  const formNetworkFee = formFee.evm ?? formFee.near ?? formFee.bitcoin ?? null
  const feeZats = swap.isZecSource
    ? (selectDepositFee(feeEstimate, savedFeeTier).feeZats ??
      previewFeeZats(savedFeeTier, feeEstimate.feeByTier[savedFeeTier] ?? null))
    : null
  const formSourceNetworkFee =
    feeZats !== null
      ? { amount: formatBaseUnitDecimalAmount(String(feeZats), ZEC_DECIMALS), symbol: 'ZEC' }
      : formNetworkFee && { amount: formNetworkFee.amount, symbol: formNetworkFee.symbol }
  const { signingReview } = state
  const nearBatchNetworkFee =
    (signingReview?.kind === 'batch' || signingReview?.kind === 'exchange') && walletOwnedSource
      ? getNearBatchNetworkFee(signingReview.review.networkFeeYocto, {
          decimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
          symbol: walletOwnedSource.networkFeeAsset.metadata.symbol
        })
      : null
  const sourceNetworkFee =
    state.viewStep === 'review'
      ? (getPreparedSwapNetworkFee(state.preparedTransfer) ??
        nearBatchNetworkFee ??
        formSourceNetworkFee)
      : formSourceNetworkFee

  const activeQuote =
    state.quote && state.quoteKey === liveQuoteRequest?.key && isRheaSwapQuoteFresh(state.quote)
      ? state.quote
      : null
  const quotedSourceRaw = liveQuoteRequest
    ? quotedDebitRaw(
        liveQuoteRequest.request.swapType,
        liveQuoteRequest.amount,
        activeQuote?.amountIn
      )
    : undefined
  const formAppFee =
    activeQuote?.appFeeBps && quotedSourceRaw
      ? { sourceAmountRaw: quotedSourceRaw, bps: activeQuote.appFeeBps }
      : undefined

  return {
    formFee,
    feeTier,
    formFeeEdit,
    savedFeeTier,
    selectFormFee,
    sourceNetworkFee,
    activeQuote,
    quotedSourceRaw,
    formAppFee
  }
}

export function usePublicSendGasBalance(
  flow: ReturnType<typeof useLockedQuoteFlow>,
  feeLoading: boolean,
  feeAmountRaw: string | null,
  l1FeeWei: string | null,
  standardFeeAmountRaw?: string | null
) {
  const { t } = useTranslation()
  const source = flow.walletOwnedSource
  const asset = source?.networkFeeAsset
  const stationFee = useGasStationFormFeeBalance({
    enabled: flow.gasStationSupported && Boolean(feeAmountRaw),
    walletId: flow.walletId,
    networkMode: flow.currentNetwork,
    chainId: source?.chain.chain.id ?? '',
    feeAmountRaw,
    standardFeeAmountRaw,
    nativeDecimals:
      source?.family === 'evm' || source?.family === 'near'
        ? source.networkFeeAsset.metadata.decimals
        : undefined,
    feeLoading,
    payer: flow.gas.payer
  })
  const gasBalanceNotice =
    flow.gasStationSupported && asset
      ? resolveGasPayerBalanceNotice(
          {
            payer: flow.gas.payer,
            nativeSymbol: asset.metadata.symbol,
            nativeAvailableRaw: asset.balance.availableRaw,
            feeRaw: feeAmountRaw,
            l1FeeWei,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  return { stationFee, gasBalanceNotice }
}
