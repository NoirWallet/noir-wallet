import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type { Translator } from '@/i18n/translator'
import { presentBlockedSwapReview } from './swap-quote-error-message'
import type {
  PrivateQuotePurpose,
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken
} from '@/services/swap/rhea'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import { getQuoteFeeCapabilities, matchesRheaQuoteSource } from '@/services/chains/quote-transfers'
import { liveFeePolicy } from '@/services/send/network-fee-presentation'
import type { RheaExecutionReview } from './rhea/rhea-swap-client'
import { getNearBatchNetworkFee } from './swap-page-model'
import {
  createRheaSwapBinding,
  getQuoteDepositReviewFee,
  loadQuoteDepositEvmFeePreviews,
  type PreparedQuoteDepositTransfer,
  quoteDepositTransferClient
} from '@/services/swap/quote-deposit-transfer-client'
import {
  batchFundingAmount,
  previewSwapFormEvmTier,
  swapFormEvmTierMaximumFeeWei,
  estimateSwapFormEvmFee,
  estimateSwapFormNearFee,
  prepareSwapFormBitcoinFee,
  swapFormFeeRequired,
  type SwapFormBitcoinFeePreview,
  type SwapFormEvmFeePreview,
  type SwapFormNearFeePreview
} from '@/services/swap/swap-network-fee'

export interface SwapFeeInput {
  readonly purpose: PrivateQuotePurpose | null
  readonly quote: RheaSwapQuoteView | null
  readonly quoteKey: string | null
  readonly liveQuoteKey: string | null
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT' | undefined
  readonly requestedAmount: string | undefined
  readonly tokenIn: RheaSwapToken | null
  readonly tokenOut: RheaSwapToken | null
  readonly portfolio: PortfolioReadModel | null
  readonly walletOwnedSource: WalletOwnedQuoteAsset | null
  readonly isZecSource: boolean
  readonly executionMode: QuoteDepositExecutionMode
  readonly feeTier: NetworkFeeTier
  readonly customFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  readonly stationPaysGas: boolean
  readonly gasStationCatalogLoading?: boolean
  readonly capabilities: EvmExecutionCapabilities
  readonly confidentiality?: 'basic'
}

export function swapFeeKey(input: SwapFeeInput) {
  return JSON.stringify([
    input.purpose,
    input.quote?.quoteHandle ?? null,
    input.quoteKey,
    input.liveQuoteKey,
    input.swapType ?? null,
    input.requestedAmount ?? null,
    input.tokenIn?.assetId ?? null,
    input.tokenOut?.assetId ?? null,
    // Estimates include tier quotes for display; the selected tier still needs its own fee preview.
    getQuoteFeeCapabilities(input.walletOwnedSource?.family)?.tiers ? input.feeTier : null,
    input.customFee,
    input.stationPaysGas,
    input.gasStationCatalogLoading === true,
    input.executionMode,
    input.walletOwnedSource
      ? [
          input.walletOwnedSource.family,
          input.walletOwnedSource.chain.chain.id,
          input.walletOwnedSource.refundAddress,
          input.walletOwnedSource.sourceAssetId
        ]
      : input.isZecSource
        ? 'zcash'
        : null,
    input.confidentiality ?? null,
    // Callers rebuild this object every render; compare the capability flags instead.
    input.capabilities.transaction,
    input.capabilities.dapp,
    input.capabilities.personalSign,
    input.capabilities.typedData,
    input.capabilities.approval,
    input.capabilities.combinedApproval
  ])
}

export function waitingForSwapGasCatalog(input: SwapFeeInput) {
  return (
    input.gasStationCatalogLoading === true &&
    getQuoteFeeCapabilities(input.walletOwnedSource?.family)?.gasStation === true
  )
}

export function swapFeeControls(family: unknown) {
  const capabilities = getQuoteFeeCapabilities(family)
  const picker = capabilities?.tiers ?? null
  return {
    picker,
    customGas: picker !== null && liveFeePolicy[picker].customGas,
    gasStation: capabilities?.gasStation === true
  }
}

type FeeSource = Pick<WalletOwnedQuoteAsset, 'sourceAssetId' | 'refundAddress'>

export type SwapFeePreview = (
  | (SwapFormEvmFeePreview & { readonly kind: 'gas' })
  | (SwapFormBitcoinFeePreview & { readonly kind: 'reserved' })
  | (SwapFormNearFeePreview & { readonly kind: 'batch' })
) &
  FeeSource

export function matchesFeeSource(preview: FeeSource, source: WalletOwnedQuoteAsset | null) {
  return (
    source !== null &&
    preview.sourceAssetId === source.sourceAssetId &&
    preview.refundAddress === source.refundAddress
  )
}

export function swapFeeFundingAmount(
  preview: SwapFeePreview | null,
  source: WalletOwnedQuoteAsset | null,
  amountRaw: string | undefined
) {
  if (preview?.kind !== 'batch' || !source || !matchesFeeSource(preview, source)) return null
  return batchFundingAmount(source, amountRaw ?? '0', preview)
}

export function signingNetworkFee(
  review: RheaExecutionReview | null,
  source: WalletOwnedQuoteAsset | null
) {
  return (review?.kind === 'batch' || review?.kind === 'exchange') && source
    ? getNearBatchNetworkFee(review.review.networkFeeYocto, source.networkFeeAsset.metadata)
    : null
}

export function publicSendFees(input: {
  source: WalletOwnedQuoteAsset | null
  preview: SwapFeePreview | null
  prepared: PreparedQuoteDepositTransfer | null
  signing: RheaExecutionReview | null
  tier: NetworkFeeTier
  crossChain?: { quotedRaw?: string; reviewedRaw?: string }
}) {
  const { source, prepared, signing, tier, crossChain } = input
  const preview = input.preview && matchesFeeSource(input.preview, source) ? input.preview : null
  const controls = swapFeeControls(source?.family)
  const gas =
    preview?.kind === 'gas' && source && controls.customGas
      ? crossChain
        ? previewSwapFormEvmTier(preview, tier, source.networkFeeAsset.metadata.decimals)
        : preview
      : null
  const funding = crossChain
    ? swapFeeFundingAmount(preview, source, crossChain.quotedRaw)
    : preview?.kind === 'batch'
      ? preview.fundingAmountRaw
      : null
  const batch = signing?.kind === 'batch' ? signing.review : null
  const reviewed =
    batch && source
      ? crossChain
        ? batchFundingAmount(source, crossChain.reviewedRaw ?? '0', {
            maximumNetworkFee: batch.networkFeeYocto,
            storageReserve: batch.storageReserveYocto,
            attachedDeposits: batch.attachedDepositsYocto
          })
        : batch.networkFeeYocto
      : prepared &&
          controls.gasStation &&
          prepared.family === source?.family &&
          matchesFeeSource(prepared.source, source)
        ? getQuoteDepositReviewFee(prepared)?.amountRaw
        : null
  const amountRaw = gas?.amountRaw ?? funding ?? reviewed ?? null
  return {
    controls,
    gas,
    funding,
    amountRaw,
    standardRaw: gas ? (swapFormEvmTierMaximumFeeWei(gas)?.standard ?? null) : amountRaw
  }
}

export function reviewFeeControls(
  prepared: PreparedQuoteDepositTransfer | null,
  tier: NetworkFeeTier | undefined,
  executionMode: QuoteDepositExecutionMode = 'main'
) {
  const { picker, customGas } = swapFeeControls(prepared?.family)
  if (!customGas || prepared?.family !== 'evm') return { picker }
  const summary = prepared.review.review.summary
  const fields = summary.schema === 'evm.transaction.v1' ? summary.fields : null
  return {
    picker,
    amountRaw: fields?.maximumFeeWei,
    details: fields
      ? {
          gasLimit: fields.gasLimit,
          maxFeePerGasWei: fields.maxFeePerGasWei ?? null,
          maxPriorityFeePerGasWei: fields.maxPriorityFeePerGasWei ?? null,
          gasPriceWei: fields.gasPriceWei,
          transactionType:
            fields.transactionType === 'legacy' ? ('legacy' as const) : ('eip1559' as const)
        }
      : undefined,
    loadTierPreviews: () => loadQuoteDepositEvmFeePreviews(prepared, executionMode, tier)
  }
}

export interface SwapFeeResult {
  readonly preview: SwapFeePreview | null
  readonly required: boolean
  readonly ready: boolean
  readonly error: string | null
  readonly depositAddress?: string
}

const noFee: SwapFeeResult = {
  preview: null,
  required: false,
  ready: true,
  error: null
}

export function discardSwapFee(result: SwapFeeResult | null) {
  if (result?.preview?.kind === 'reserved')
    void quoteDepositTransferClient.reject(result.preview.prepared).catch(() => {})
}

export async function prepareSwapFee(
  input: SwapFeeInput,
  review: RheaSwapReviewView,
  isCurrent: () => boolean,
  t?: Translator
): Promise<SwapFeeResult | null> {
  const {
    walletOwnedSource: source,
    quote,
    purpose,
    tokenIn,
    tokenOut,
    portfolio,
    confidentiality,
    feeTier,
    capabilities,
    customFee,
    executionMode,
    stationPaysGas
  } = input
  if (!purpose || !quote || !tokenIn || !tokenOut || !isCurrent()) return null
  if (review.execution.kind === 'zcash-transfer') {
    if (!review.execution.target || review.execution.amountRaw !== review.amountIn)
      throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
    return { ...noFee, required: true, depositAddress: review.execution.target }
  }
  if (!source) throw new Error('The selected source asset is unavailable')
  const { sourceAssetId, refundAddress } = source
  const bind = () =>
    createRheaSwapBinding({
      source,
      purpose,
      tokenIn,
      tokenOut,
      quote,
      review,
      portfolio,
      confidentiality
    })
  switch (review.execution.kind) {
    case 'evm-transaction':
    case 'evm-signature': {
      if (!matchesRheaQuoteSource(source, review.execution.kind)) break
      const estimated = await estimateSwapFormEvmFee({
        source,
        review,
        binding: bind(),
        executionMode,
        capabilities,
        feeTier,
        customFee,
        stationPaysGas,
        allowCombinedApproval: true,
        isCurrent
      })
      if (!isCurrent() || estimated.kind === 'cancelled') return null
      if (estimated.kind === 'signature-required') return noFee
      if (estimated.kind === 'blocked')
        return {
          ...noFee,
          required: swapFormFeeRequired(review.execution.kind),
          ready: false,
          error: presentBlockedSwapReview(
            estimated.reason,
            source.networkFeeAsset.metadata.symbol,
            t
          )
        }
      return {
        ...noFee,
        required: true,
        preview: { kind: 'gas', sourceAssetId, refundAddress, ...estimated.preview }
      }
    }
    case 'bitcoin-transfer': {
      if (!matchesRheaQuoteSource(source, review.execution.kind)) break
      const bitcoin = await prepareSwapFormBitcoinFee({
        source,
        review,
        binding: bind(),
        feeTier,
        executionMode,
        isCurrent
      })
      return bitcoin
        ? {
            ...noFee,
            required: true,
            preview: { kind: 'reserved', sourceAssetId, refundAddress, ...bitcoin }
          }
        : null
    }
    case 'near-transaction-batch': {
      if (!matchesRheaQuoteSource(source, review.execution.kind)) break
      const near = await estimateSwapFormNearFee({
        source,
        review,
        binding: bind(),
        executionMode,
        stationPaysGas,
        isCurrent
      })
      return near
        ? {
            ...noFee,
            required: true,
            preview: { kind: 'batch', sourceAssetId, refundAddress, ...near }
          }
        : null
    }
    case 'omni-trade-signature':
      return noFee
    default:
      if (matchesRheaQuoteSource(source, review.execution.kind)) return noFee
      break
  }
  throw new Error('The selected source asset is unavailable')
}
