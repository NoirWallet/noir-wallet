import { NOIR_RECEIVE_REFERRAL, NOIR_SWAP_REFERRAL, ZEC_ZCASH_ASSET } from '@/config/intents'
import { validateNativeZecIntentsQuote } from '@/core/swap/native-zec-intents-quote'
import {
  assertConfidentialQuoteBinding,
  type ConfidentialQuote,
  type ConfidentialQuoteBinding
} from '@/core/transactions/confidential-funding-binding'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/transactions/native-zec-intents-swap'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import { readConfidentialQuoteAppFees } from '@/services/clients/near-intents/confidential/funding-api'
import { fetchQuote } from '@/services/clients/near-intents/one-click/swap-quote'

export type RequestNativeZecConfidentialQuote = (
  input: ConfidentialQuoteBinding & {
    readonly referral: typeof NOIR_SWAP_REFERRAL | typeof NOIR_RECEIVE_REFERRAL
    readonly depositType: 'ORIGIN_CHAIN'
    readonly refundType: 'ORIGIN_CHAIN'
    readonly recipientType: 'CONFIDENTIAL_INTENTS'
    readonly refundTo: string
    readonly dry: false
    readonly viewer: OneClickViewer | null
  }
) => Promise<ConfidentialQuote>

export async function requestNativeZecIntentsQuote(
  input: Omit<PrepareNativeZecIntentsSwapInput, 'walletId' | 'accountId' | 'requestId'>,
  recipient: string,
  viewer: OneClickViewer | null,
  hardwareViewer: boolean,
  quoteConfidential?: RequestNativeZecConfidentialQuote
) {
  const { amountZats, refundAddress, slippageBps } = input
  const destinationAsset = input.destination.protocolAssetId
  const confidential = input.recipientType === 'CONFIDENTIAL_INTENTS'
  let confidentialQuote: ConfidentialQuote | undefined
  if (confidential) {
    const binding = {
      originAsset: ZEC_ZCASH_ASSET,
      destinationAsset,
      amountRaw: amountZats,
      signerId: recipient,
      refundTo: refundAddress,
      recipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps
    } as const
    confidentialQuote = await quoteConfidential?.({
      ...binding,
      referral: input.userAction === 'swap' ? NOIR_SWAP_REFERRAL : NOIR_RECEIVE_REFERRAL,
      dry: false,
      viewer
    })
    if (!confidentialQuote) throw new Error('Native ZEC Confidential quote is unavailable')
    assertConfidentialQuoteBinding(confidentialQuote, binding)
  }
  const result = confidential
    ? null
    : await fetchQuote({
        originAsset: ZEC_ZCASH_ASSET,
        destinationAsset,
        amount: amountZats,
        refundTo: refundAddress,
        recipient,
        slippageTolerance: slippageBps,
        validateQuoteRequest: true,
        viewer
      })
  const quote = confidentialQuote?.quote ?? result?.quoteSuccessResult?.quote
  if (!quote || (!confidential && result?.quoteStatus !== 'success')) {
    throw new Error(result?.message ?? 'Native ZEC Intents quote is unavailable')
  }
  const appFeeBps = confidentialQuote
    ? readConfidentialQuoteAppFees(confidentialQuote).reduce((total, fee) => total + fee.fee, 0)
    : result?.quoteSuccessResult?.appFeeBps
  const expiresAt = validateNativeZecIntentsQuote(input, quote, hardwareViewer, Date.now())
  return { quote, appFeeBps, expiresAt }
}
