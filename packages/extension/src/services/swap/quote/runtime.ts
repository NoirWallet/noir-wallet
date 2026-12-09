import type {
  NativeZecIntentsSwapReview,
  PrepareNativeZecIntentsSwapInput
} from '@/core/services/native-zec-intents-swap'
import { parseRheaSwapQuoteRequest, type RheaSwapQuoteView } from '@/services/swap/rhea-swap/model'
import type {
  BestSwapQuoteResponse,
  SwapQuoteRequest,
  SwapZcashFundingSource
} from '@/services/swap/types'
import type { Network } from '@/types/wallet'
import {
  createOneClickSwapQuoteProvider,
  createRheaSwapQuoteProvider,
  quoteBestSwap as selectBestSwapQuote
} from './index'
import { isOneClickZecSwapSupported } from './zec'

interface NativeZecIntentsQuoteService {
  prepareNativeZecIntentsSwap(
    input: PrepareNativeZecIntentsSwapInput
  ): Promise<NativeZecIntentsSwapReview>
  cancelNativeZecIntentsSwap(quoteId: string): Promise<boolean>
}

function readFundingSource(
  value: unknown,
  zcashSource: boolean
): SwapZcashFundingSource | undefined {
  if (!zcashSource) {
    if (value !== undefined) throw new Error('Swap funding source is invalid.')
    return undefined
  }
  if (value !== 'transparent' && value !== 'shielded') {
    throw new Error('Swap funding source is invalid.')
  }
  return value
}

function assertOneClickMatchesRequest(
  input: PrepareNativeZecIntentsSwapInput,
  request: SwapQuoteRequest
): void {
  if (
    input.network !== request.network ||
    input.walletId !== request.walletId ||
    input.accountId !== request.accountId ||
    input.amountZats !== request.amountIn ||
    input.slippageBps !== request.slippageBps ||
    input.refundAddress !== request.sender ||
    input.destination.recipient !== request.recipient ||
    (input.recipientType !== undefined && input.recipientType !== 'DESTINATION_CHAIN') ||
    input.userAction !== undefined ||
    input.fundingSource !== request.zcashFundingSource
  ) {
    throw new Error('Swap quote request is inconsistent.')
  }
}

function assertOneClickReview(
  review: NativeZecIntentsSwapReview,
  input: PrepareNativeZecIntentsSwapInput
): NativeZecIntentsSwapReview {
  if (
    review.walletId !== input.walletId ||
    review.accountId !== input.accountId ||
    review.amountZats !== input.amountZats ||
    review.destination.chainId !== input.destination.chainId ||
    review.destination.assetId !== input.destination.assetId ||
    review.destination.protocolAssetId !== input.destination.protocolAssetId ||
    review.destination.recipient !== input.destination.recipient ||
    review.recipientType !== undefined
  ) {
    throw new Error('Swap quote changed. Try again.')
  }
  return review
}

/**
 * Quotes a public wallet swap and keeps the best executable quote. Provider
 * eligibility follows the pair: a shielded native ZEC source can also use a
 * direct 1Click deposit, and every other public pair is quoted by RHEA.
 * Background supplies the active account and the quote-session owners.
 */
export async function quoteBestSwap(input: {
  readonly message: Readonly<Record<string, unknown>>
  readonly network: Network
  readonly activeAccount: Readonly<{ walletId: string; accountId: string }> | null
  readonly quoteRhea: (
    request: unknown,
    purpose: 'wallet-swap',
    zcashFundingSource: SwapZcashFundingSource | undefined
  ) => Promise<RheaSwapQuoteView>
  readonly discardRhea: (quoteHandle: string) => Promise<void>
  readonly nativeIntents: NativeZecIntentsQuoteService | null
}): Promise<BestSwapQuoteResponse> {
  const rheaRequest = parseRheaSwapQuoteRequest(input.message.request)
  if (rheaRequest.confidentiality !== undefined) {
    throw new Error('Best-price swap quotes require a public route.')
  }
  const zcashFundingSource = readFundingSource(
    input.message.zcashFundingSource,
    rheaRequest.fromChain === 'zcash'
  )
  if (!input.activeAccount) throw new Error('Wallet accounts are unavailable')
  const request: SwapQuoteRequest = {
    network: input.network,
    walletId: input.activeAccount.walletId,
    accountId: input.activeAccount.accountId,
    tokenIn: {
      chain: rheaRequest.tokenIn.chain,
      assetId: rheaRequest.tokenIn.address,
      decimals: rheaRequest.tokenIn.decimals ?? -1
    },
    tokenOut: {
      chain: rheaRequest.tokenOut.chain,
      assetId: rheaRequest.tokenOut.address,
      decimals: rheaRequest.tokenOut.decimals ?? -1
    },
    amountIn: rheaRequest.amountIn,
    slippageBps: rheaRequest.slippageBps,
    sender: rheaRequest.sender,
    recipient: rheaRequest.recipient,
    zcashFundingSource
  }
  const oneClick = input.message.oneClick as PrepareNativeZecIntentsSwapInput | undefined
  if (oneClick && !isOneClickZecSwapSupported(request)) {
    throw new Error('Swap quote request is inconsistent.')
  }
  if (oneClick) assertOneClickMatchesRequest(oneClick, request)
  const nativeIntents = input.nativeIntents
  const { best } = await selectBestSwapQuote(request, [
    createRheaSwapQuoteProvider({
      available: () => true,
      quote: () => input.quoteRhea(input.message.request, 'wallet-swap', zcashFundingSource),
      discard: input.discardRhea
    }),
    createOneClickSwapQuoteProvider({
      available: () => Boolean(oneClick && nativeIntents),
      prepare: async () => {
        const review = await nativeIntents!.prepareNativeZecIntentsSwap(oneClick!)
        try {
          return assertOneClickReview(review, oneClick!)
        } catch (error) {
          await nativeIntents!.cancelNativeZecIntentsSwap(review.quoteId).catch(() => false)
          throw error
        }
      },
      cancel: quoteId => nativeIntents!.cancelNativeZecIntentsSwap(quoteId)
    })
  ])
  return best.provider === 'rhea'
    ? Object.freeze({ provider: 'rhea' as const, quote: best.view })
    : Object.freeze({ provider: 'one-click' as const, review: best.view })
}
