import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/transactions/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer
} from './quote-deposit-transfer-client'
import { assertTransferReviewBinding, isCurrentRheaSwapQuote } from './quote-review'
import type { RheaSwapQuoteView, RheaSwapReviewView } from './rhea'
import { prepareWalletReview, type PendingRheaEvmAfterApproval } from './rhea/rhea-review'
import {
  resolveSwapProviderQuote,
  retrySwapRead,
  rheaSwapClient,
  type RheaExecutionReview
} from './rhea/rhea-swap-client'
import { assertSwapReviewMatchesRequest } from './swap-network-fee'
import type { buildLiveSwapQuoteRequest } from './swap-page-model'
import { SwapQuoteError, presentBlockedSwapReview } from './swap-quote-error-message'
import type { Translator } from '@/i18n/translator'

type WalletInput = Parameters<typeof prepareWalletReview>[0]
type BindingInput = Parameters<typeof createRheaSwapBinding>[0]
type ReviewPolicy =
  | {
      kind: 'locked'
      checkMinimum: (minimum: string) => boolean
      begin: (indicative: RheaSwapQuoteView) => void
    }
  | {
      kind: 'swap'
      t?: Translator
      finalized?: { quote: RheaSwapQuoteView; review: RheaSwapReviewView }
      formReview: RheaSwapReviewView | null
      selectedProvider: () => string | null
      onStageFailure?: (stage: string) => void
      recovery?: { reuseApprovedQuote: boolean; onRefresh: () => void }
      onQuote: (quote: RheaSwapQuoteView) => void
    }

interface WalletState {
  preparedTransfer: PreparedQuoteDepositTransfer | null
  signingReview: RheaExecutionReview | null
  pendingApproval: PendingRheaEvmAfterApproval | null
}

interface ReviewState extends WalletState {
  quote: RheaSwapQuoteView
  quoteKey: string
  review: RheaSwapReviewView
  amountOut: string
  depositAddress: string
  preparationError: string | null
}

interface ReviewInput
  extends
    Pick<BindingInput, 'portfolio' | 'tokenIn' | 'tokenOut'>,
    Pick<
      WalletInput,
      | 'executionMode'
      | 'capabilities'
      | 'allowCombinedApproval'
      | 'feeTier'
      | 'feeEdit'
      | 'debugRequestId'
      | 'isCurrent'
    > {
  live: NonNullable<ReturnType<typeof buildLiveSwapQuoteRequest>>
  purpose: NonNullable<Parameters<typeof rheaSwapClient.quote>[1]>
  previous: WalletState & { quote: RheaSwapQuoteView | null; quoteKey: string | null }
  policy: ReviewPolicy
  source: WalletInput['source'] | null
  isZecSource: boolean
  fundingSource: Parameters<typeof rheaSwapClient.quote>[2]
  customFee: WalletInput['customFee']
  onReleased: (state: WalletState) => void
  onReady: (state: ReviewState, expiresAt: number) => void
}

async function prepareBoundWallet(
  input: ReviewInput,
  quote: RheaSwapQuoteView,
  review: RheaSwapReviewView,
  measure: WalletInput['measure']
) {
  const {
    source,
    portfolio,
    purpose,
    tokenIn,
    tokenOut,
    live,
    policy,
    executionMode,
    capabilities,
    allowCombinedApproval,
    feeTier,
    feeEdit,
    debugRequestId,
    isCurrent
  } = input
  if (!source) throw new Error('The selected source asset is unavailable')
  const binding = createRheaSwapBinding({
    source,
    portfolio,
    purpose,
    tokenIn,
    tokenOut,
    quote,
    review,
    confidentiality: live.request.confidentiality
  })
  if (policy.kind === 'locked') assertTransferReviewBinding(binding, review)
  return prepareWalletReview({
    source,
    review,
    binding,
    executionMode,
    capabilities,
    allowCombinedApproval,
    feeTier,
    feeEdit,
    customFee: input.customFee,
    debugRequestId,
    isCurrent,
    measure,
    measureRead: measure
  })
}

async function releaseWalletReview({ preparedTransfer, signingReview }: WalletState) {
  if (preparedTransfer) await quoteDepositTransferClient.reject(preparedTransfer).catch(() => {})
  if (signingReview)
    await rheaSwapClient.cancelExecution(signingReview.review.quoteHandle).catch(() => {})
}

export async function prepareQuoteReview(input: ReviewInput): Promise<boolean> {
  const { previous, policy, live, isCurrent } = input
  if (previous.preparedTransfer || previous.signingReview) await releaseWalletReview(previous)
  if (!isCurrent()) return false
  const wallet: WalletState = { preparedTransfer: null, signingReview: null, pendingApproval: null }
  input.onReleased({ ...wallet })
  const swap = policy.kind === 'swap' ? policy : null
  const measure: WalletInput['measure'] = async (stage, operation) => {
    try {
      return await operation()
    } catch (error) {
      swap?.onStageFailure?.(stage)
      throw error
    }
  }
  const recovery = swap?.recovery
  let quote = swap?.finalized?.quote ?? previous.quote
  const reuse =
    swap && !recovery
      ? quote && isRheaSwapQuoteFresh(quote)
      : recovery?.reuseApprovedQuote !== false &&
        isCurrentRheaSwapQuote(quote, previous.quoteKey, live.key)
  let published = false
  let unclaimedHandle: string | undefined
  try {
    if (!swap?.finalized && (!quote || !reuse)) {
      recovery?.onRefresh()
      const read = () =>
        rheaSwapClient.quote(
          live.request,
          input.purpose,
          input.isZecSource ? input.fundingSource : undefined
        )
      quote = await measure('refresh-review-quote', () =>
        swap ? retrySwapRead(read, isCurrent) : read()
      )
      const provider = !recovery && isCurrent() && swap?.selectedProvider()
      if (provider) {
        quote = await resolveSwapProviderQuote(quote, provider)
        if (!quote) throw new SwapQuoteError('provider-unavailable')
      }
      unclaimedHandle = quote.quoteHandle
    }
    if (!quote || !isCurrent()) return false
    swap?.onQuote(quote)
    if (policy.kind === 'locked') {
      if (!policy.checkMinimum(quote.minAmountOut)) return false
      policy.begin(previous.quoteKey === live.key && previous.quote ? previous.quote : quote)
    }
    const cached =
      swap?.finalized?.review ??
      (input.isZecSource && !recovery && swap?.formReview?.quoteHandle === quote.quoteHandle
        ? swap.formReview
        : null)
    const handle = quote.quoteHandle
    const review = cached ?? (await measure('rhea-prepare', () => rheaSwapClient.prepare(handle)))
    if (!isCurrent()) return false
    if (policy.kind === 'locked') Object.freeze(review)
    assertSwapReviewMatchesRequest(review, {
      quote,
      swapType: live.request.swapType ?? 'EXACT_INPUT',
      requestedAmount: live.amount
    })
    if (policy.kind === 'locked') {
      if (!policy.checkMinimum(review.minAmountOut)) return false
      if (review.recipient !== live.request.recipient)
        throw new Error('Transfer recipient does not match the request')
    }
    let preparationError = null
    if (!input.isZecSource) {
      const action = await prepareBoundWallet(input, quote, review, measure)
      if (action.kind === 'cancelled') return false
      if (action.kind === 'prepared') {
        wallet.preparedTransfer = action.transfer
        wallet.pendingApproval = action.afterApproval
      } else if (action.kind === 'signing') wallet.signingReview = action.signing
      else {
        if (recovery) throw new Error(action.notice)
        preparationError =
          policy.kind === 'swap' && input.source
            ? presentBlockedSwapReview(
                action.reason,
                input.source.networkFeeAsset.metadata.symbol,
                policy.t
              )
            : action.notice
      }
    }
    if (!isCurrent()) return false
    const { kind, target } = review.execution
    input.onReady(
      {
        ...wallet,
        quote,
        quoteKey: live.key,
        review,
        preparationError,
        amountOut: formatBaseUnitDecimalAmount(review.estimatedOut, input.tokenOut.decimals),
        depositAddress:
          kind === 'zcash-transfer' || kind === 'bitcoin-transfer' || kind === 'evm-transaction'
            ? (target ?? '')
            : ''
      },
      getRheaSwapQuoteDeadline(quote)
    )
    published = true
    return true
  } finally {
    if (!published) {
      void releaseWalletReview(wallet)
      const handle = unclaimedHandle ?? (swap && !isCurrent() ? quote?.quoteHandle : undefined)
      if (handle) void rheaSwapClient.discard(handle).catch(() => {})
    }
  }
}
