import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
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
import {
  createRheaSwapBinding,
  quoteDepositTransferClient
} from '@/services/swap/quote-deposit-transfer-client'
import {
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

const feePolicy = {
  evm: { tiers: true, gasStation: true },
  bitcoin: { tiers: true, gasStation: false },
  near: { tiers: false, gasStation: true },
  solana: { tiers: false, gasStation: false }
} satisfies Record<WalletOwnedQuoteAsset['family'], { tiers: boolean; gasStation: boolean }>

function sourcePolicy(input: SwapFeeInput) {
  return input.walletOwnedSource && feePolicy[input.walletOwnedSource.family]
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
    sourcePolicy(input)?.tiers ? input.feeTier : null,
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
  return input.gasStationCatalogLoading === true && sourcePolicy(input)?.gasStation === true
}

export interface SwapFeeResult {
  readonly bitcoin: SwapFormBitcoinFeePreview | null
  readonly evm: SwapFormEvmFeePreview | null
  readonly near: SwapFormNearFeePreview | null
  readonly required: boolean
  readonly ready: boolean
  readonly error: string | null
  readonly depositAddress?: string
}

const noFee: SwapFeeResult = {
  bitcoin: null,
  evm: null,
  near: null,
  required: false,
  ready: true,
  error: null
}

export function discardSwapFee(result: SwapFeeResult | null) {
  if (result?.bitcoin)
    void quoteDepositTransferClient.reject(result.bitcoin.prepared).catch(() => {})
}

export async function prepareSwapFee(
  input: SwapFeeInput,
  review: RheaSwapReviewView,
  isCurrent: () => boolean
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
      if (source.family !== 'evm') break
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
          error: estimated.notice
        }
      return { ...noFee, required: true, evm: estimated.preview }
    }
    case 'bitcoin-transfer': {
      if (source.family !== 'bitcoin') break
      const bitcoin = await prepareSwapFormBitcoinFee({
        source,
        review,
        binding: bind(),
        feeTier,
        executionMode,
        isCurrent
      })
      return bitcoin ? { ...noFee, required: true, bitcoin } : null
    }
    case 'near-transaction-batch': {
      if (source.family !== 'near') break
      const near = await estimateSwapFormNearFee({
        source,
        review,
        binding: bind(),
        executionMode,
        stationPaysGas,
        isCurrent
      })
      return near ? { ...noFee, required: true, near } : null
    }
    case 'solana-transaction':
      if (source.family === 'solana') return noFee
      break
    case 'omni-trade-signature':
      return noFee
  }
  throw new Error('The selected source asset is unavailable')
}
