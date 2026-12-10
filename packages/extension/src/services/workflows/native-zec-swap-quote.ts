import { NOIR_RECEIVE_REFERRAL, NOIR_SWAP_REFERRAL, ZEC_ZCASH_ASSET } from '@/config/intents'
import {
  assertConfidentialQuoteBinding,
  type ConfidentialQuote
} from '@/core/transactions/confidential-funding'
import type { OneClickViewer } from '@/core/transactions/domain/one-click-order'
import { readConfidentialQuoteAppFees } from '@/services/clients/near-intents/confidential/quote'
import { fetchQuote } from '@/services/swap/providers/one-click/quote'

export type QuoteNativeZecConfidential = (
  input: Readonly<{
    referral: typeof NOIR_SWAP_REFERRAL | typeof NOIR_RECEIVE_REFERRAL
    originAsset: string
    destinationAsset: string
    amountRaw: string
    signerId: string
    refundTo: string
    slippageBps: number
    viewer: OneClickViewer | null
  }>
) => Promise<ConfidentialQuote>

export async function quoteNativeZecSwap(
  input: Readonly<{
    destinationAsset: string
    amountZats: string
    refundAddress: string
    slippageBps: number
    userAction?: 'swap'
    recipient: string
    confidential: boolean
    viewer?: OneClickViewer
  }>,
  quoteConfidential?: QuoteNativeZecConfidential
) {
  const { confidential, recipient, viewer } = input
  const confidentialQuote = confidential
    ? await quoteConfidential?.({
        referral: input.userAction === 'swap' ? NOIR_SWAP_REFERRAL : NOIR_RECEIVE_REFERRAL,
        originAsset: ZEC_ZCASH_ASSET,
        destinationAsset: input.destinationAsset,
        amountRaw: input.amountZats,
        signerId: recipient,
        refundTo: input.refundAddress,
        slippageBps: input.slippageBps,
        viewer: viewer ?? null
      })
    : undefined
  if (confidential && !confidentialQuote)
    throw new Error('Native ZEC Confidential quote is unavailable')
  if (confidentialQuote)
    assertConfidentialQuoteBinding(confidentialQuote, {
      originAsset: ZEC_ZCASH_ASSET,
      destinationAsset: input.destinationAsset,
      amountRaw: input.amountZats,
      signerId: recipient,
      refundTo: input.refundAddress,
      recipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: input.slippageBps
    })
  const result = confidential
    ? null
    : await fetchQuote({
        originAsset: ZEC_ZCASH_ASSET,
        destinationAsset: input.destinationAsset,
        amount: input.amountZats,
        refundTo: input.refundAddress,
        recipient,
        slippageTolerance: input.slippageBps,
        validateQuoteRequest: true,
        viewer: viewer ?? null
      })
  const quote = confidentialQuote?.quote ?? result?.quoteSuccessResult?.quote
  if (!quote || (!confidential && result?.quoteStatus !== 'success')) {
    throw new Error(result?.message ?? 'Native ZEC Intents quote is unavailable')
  }
  const appFeeBps = confidentialQuote
    ? readConfidentialQuoteAppFees(confidentialQuote).reduce((total, fee) => total + fee.fee, 0)
    : undefined
  return { quote, appFeeBps }
}
