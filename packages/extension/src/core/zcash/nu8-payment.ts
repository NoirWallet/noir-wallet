import { FEE_QUOTE_TTL_MS, type QuotedFeeEstimate } from '../../config/fee.ts'
import { ZEC_DECIMALS } from '../../config/wallet.ts'
import { parseDisplayUnitAmount } from '../../lib/number-format.ts'
import type {
  AccountAddresses,
  FundingSource,
  Network,
  Nu8PaymentReview,
  QuoteBinding,
  Transaction
} from '../../types/wallet.ts'
import type { WebWallet } from '../../lib/wasm-pkg/zcash_wallet_wasm'
import { isBonsaiNativeZecIntentsSwap } from '@/services/swap/intents/native-zec-intents-swap.ts'
import { getBonsaiReceiverIndex, type BonsaiAccountProjection } from './bonsai.ts'
import {
  isRecord,
  isZatsString,
  parseTransferEstimate,
  type WasmTransferQuoteId,
  ZcashFeeQuoteExpiredError
} from './transfer-result.ts'

export type Nu8PaymentSource = Pick<Nu8PaymentReview, 'intent' | 'sourceAddress'> & {
  fundingSource: FundingSource
  to: string
}

export function getNu8PaymentDestinationIssue({
  intent,
  fundingSource,
  sourceAddress,
  to,
  ownBonsaiAddress
}: Nu8PaymentSource & {
  ownBonsaiAddress?: string
}): 'same-address' | 'invalid-migration' | undefined {
  if (sourceAddress === to) return 'same-address'
  if (
    intent === 'migration' &&
    (fundingSource === 'bonsai' || !ownBonsaiAddress || to !== ownBonsaiAddress)
  ) {
    return 'invalid-migration'
  }
}

export function resolveNu8PaymentReceiver(
  request: Nu8PaymentSource,
  addresses: AccountAddresses,
  projection: BonsaiAccountProjection | undefined
): number | undefined {
  const ownBonsaiAddress = projection?.defaultAddress ?? addresses.bonsai
  if (getNu8PaymentDestinationIssue({ ...request, ownBonsaiAddress })) {
    throw new Error('NU8 payment does not match its intended destination.')
  }
  if (request.fundingSource === 'bonsai') {
    return getBonsaiReceiverIndex(projection, request.sourceAddress)
  }
  if (request.sourceAddress !== addresses[request.fundingSource]) {
    throw new Error('Select a source address from the active account.')
  }
}

export type Nu8PaymentBinding = Readonly<{
  network: Network
  walletId: string
  accountId: string
  to: string
  fundingSource: FundingSource
  amountZats: string
  review: Nu8PaymentReview
  quoteBinding?: QuoteBinding
  feeQuoteId?: string
  marginalFeeZats?: number
}>

function paymentKey(binding: Nu8PaymentBinding): string {
  const { network, walletId, accountId, to, fundingSource, amountZats, review } = binding
  return JSON.stringify([
    network,
    walletId,
    accountId,
    to,
    fundingSource,
    amountZats,
    review.intent,
    review.sourceAddress,
    review.feeZats,
    review.max,
    binding.feeQuoteId,
    binding.marginalFeeZats
  ])
}

export class Nu8NativeQuoteRegistry {
  private readonly quotes = new Map<
    string,
    { key: string; expiresAt: number; wasmQuoteId: WasmTransferQuoteId }
  >()

  bindEstimate<Quote extends QuotedFeeEstimate & { quoteId?: WasmTransferQuoteId }>(
    quote: Quote,
    binding: Omit<Nu8PaymentBinding, 'feeQuoteId' | 'marginalFeeZats' | 'review'> & {
      review: Omit<Nu8PaymentReview, 'feeZats' | 'quoteId'>
    }
  ): Omit<Quote, 'quoteId'> & { quoteId: string } {
    const { quoteId: wasmQuoteId, feeQuote, feeZats, marginalFeeZats } = quote
    if (!wasmQuoteId) throw new Error('Native NU8 transfer quote is unavailable.')
    const now = Date.now()
    for (const [id, quote] of this.quotes) {
      if (quote.expiresAt <= now) this.quotes.delete(id)
    }
    const oldest = this.quotes.keys().next().value
    if (this.quotes.size >= 256 && oldest !== undefined) this.quotes.delete(oldest)
    const id = crypto.randomUUID()
    this.quotes.set(id, {
      key: paymentKey({
        ...binding,
        review: { ...binding.review, feeZats, quoteId: id },
        feeQuoteId: feeQuote.id,
        marginalFeeZats: Number(marginalFeeZats)
      }),
      wasmQuoteId,
      expiresAt: Math.min(feeQuote.expiresAt, now + FEE_QUOTE_TTL_MS)
    })
    return { ...quote, quoteId: id }
  }

  assertApproved(binding: Nu8PaymentBinding): WasmTransferQuoteId {
    const quote = this.quotes.get(binding.review.quoteId)
    if (!quote || quote.expiresAt <= Date.now() || quote.key !== paymentKey(binding)) {
      throw new ZcashFeeQuoteExpiredError()
    }
    return quote.wasmQuoteId
  }
}

type NativeTransferRequest = {
  accountId: number
  to: string
  memo?: Uint8Array
  feeRate: bigint
  fundingSource: 'transparent' | 'shielded'
}

type NativeMaximumWallet = Pick<
  WebWallet,
  'estimate_pczt_max_transparent_transfer' | 'estimate_pczt_max_transfer'
>

export async function estimateNativeTransferMaximum(
  wallet: NativeMaximumWallet,
  request: NativeTransferRequest
): Promise<{ maxAmountZats: string; feeZats: string }> {
  const { accountId, to, memo, feeRate, fundingSource } = request
  const estimate: unknown = await (fundingSource === 'transparent'
    ? wallet.estimate_pczt_max_transparent_transfer(accountId, to, memo, feeRate)
    : wallet.estimate_pczt_max_transfer(accountId, to, memo, feeRate))
  if (
    !isRecord(estimate) ||
    !isZatsString(estimate.maxAmountZats) ||
    !isZatsString(estimate.feeZats)
  ) {
    throw new Error('Invalid max-transfer estimate returned by WASM')
  }
  return { maxAmountZats: estimate.maxAmountZats, feeZats: estimate.feeZats }
}

export async function quoteNativeTransferMaximum(
  wallet: NativeMaximumWallet & Pick<WebWallet, 'estimate_transfer'>,
  request: NativeTransferRequest & { expiryDeltaBlocks: number }
) {
  const { maxAmountZats } = await estimateNativeTransferMaximum(wallet, request)
  const { accountId, to, memo, feeRate, fundingSource, expiryDeltaBlocks } = request
  const estimate = parseTransferEstimate(
    await wallet.estimate_transfer(
      accountId,
      to,
      BigInt(maxAmountZats),
      fundingSource,
      memo,
      feeRate,
      expiryDeltaBlocks
    ),
    Number(feeRate)
  )
  if (estimate.amountZats !== maxAmountZats || !estimate.quoteId) {
    throw new Error('Invalid native Max quote returned by WASM')
  }
  return { maxAmountZats, feeZats: estimate.feeZats, quoteId: estimate.quoteId }
}

export function matchesNu8PaymentRecord(record: Transaction, binding: Nu8PaymentBinding): boolean {
  const { review, quoteBinding: quote } = binding
  const recorded = record.nu8
  const matchesRoute = quote
    ? review.intent === 'payment' &&
      !review.max &&
      record.type === 'swap' &&
      Boolean(quote.quoteHandle) &&
      (quote.provider === 'rhea-cross-chain-dex'
        ? Boolean(quote.executionId)
        : isBonsaiNativeZecIntentsSwap(quote) &&
          binding.fundingSource === 'bonsai' &&
          quote.sourceAddress === review.sourceAddress &&
          quote.oneClickOrder?.depositMemo === undefined) &&
      typeof quote.isCrossChain === 'boolean' &&
      quote.depositAddress === binding.to &&
      record.depositAddress === binding.to &&
      record.to === (quote.recipient ?? binding.to) &&
      JSON.stringify(record.quoteBinding) === JSON.stringify(quote)
    : (record.type === 'send' ||
        (record.type === 'shield' &&
          binding.fundingSource === 'bonsai' &&
          review.max &&
          review.intent === 'payment')) &&
      !record.quoteBinding &&
      record.to === binding.to
  return Boolean(
    recorded &&
    record.network === binding.network &&
    matchesRoute &&
    !record.replacesTransactionId &&
    !record.memo &&
    record.from === review.sourceAddress &&
    record.fromType === binding.fundingSource &&
    parseDisplayUnitAmount(record.amount, ZEC_DECIMALS) === binding.amountZats &&
    parseDisplayUnitAmount(record.fee, ZEC_DECIMALS) === review.feeZats &&
    recorded.intent === review.intent &&
    recorded.sourceAddress === review.sourceAddress &&
    recorded.feeZats === review.feeZats &&
    recorded.quoteId === review.quoteId &&
    recorded.max === review.max
  )
}
