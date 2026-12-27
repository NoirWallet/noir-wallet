import Big from 'big.js'
import { RHEA_ONE_CLICK_QUOTE_URL } from '@/config/intents'
import type { QuoteBinding } from '@/types/wallet'
import { request } from '@/lib/fetch'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import type { OneClickViewer } from '@/core/transactions/one-click-order'

export interface QuoteParams {
  originAsset: string
  destinationAsset: string
  amount: string
  refundTo: string
  recipient: string
  gasDepositsChainFamily?: 'evm' | 'solana' | 'near'
  gasDepositsAddress?: string
  slippageTolerance?: number
  validateQuoteRequest?: boolean
  viewer: OneClickViewer | null
  signal?: AbortSignal
}

export interface QuoteResult {
  quoteStatus: 'success' | 'error'
  message?: string
  quoteSuccessResult?: {
    appFeeBps?: number
    quote: {
      amountIn: string
      amountOut: string
      minAmountOut: string
      amountInFormatted: string
      amountOutFormatted: string
      amountInUsd?: string
      amountOutUsd?: string
      depositAddress: string
      depositMemo?: string
      deadline: string
    }
  }
}

export type SwapStatusType =
  | 'KNOWN_DEPOSIT_TX'
  | 'PENDING_DEPOSIT'
  | 'INCOMPLETE_DEPOSIT'
  | 'PROCESSING'
  | 'SUCCESS'
  | 'REFUNDED'
  | 'FAILED'

export interface SwapStatus {
  status: SwapStatusType
  swapDetails?: {
    amountOutFormatted?: string
    originChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
    destinationChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
    refundChainTxHashes?: Array<{ hash: string; explorerUrl?: string }>
  }
  originAsset?: string
  destinationAsset?: string
}

export function evaluateIntentsStatusQuoteBinding(
  binding: QuoteBinding,
  status: SwapStatus,
  destinationDecimals?: number
): 'valid' | 'mismatch' | 'unknown' {
  if (binding.originAsset && status.originAsset && status.originAsset !== binding.originAsset) {
    return 'mismatch'
  }
  if (
    binding.destinationAsset &&
    status.destinationAsset &&
    status.destinationAsset !== binding.destinationAsset
  ) {
    return 'mismatch'
  }
  const actualAmount = status.swapDetails?.amountOutFormatted
  if (!binding.minAmountOut || !actualAmount) return 'valid'
  if (
    destinationDecimals === undefined ||
    !Number.isSafeInteger(destinationDecimals) ||
    destinationDecimals < 0 ||
    !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(actualAmount)
  ) {
    return 'unknown'
  }
  return new Big(actualAmount).times(new Big(10).pow(destinationDecimals)).lt(binding.minAmountOut)
    ? 'mismatch'
    : 'valid'
}

export async function postExactNearIntentsQuote(
  body: object,
  signal?: AbortSignal
): Promise<unknown> {
  assertMainnetProtocolFeature('Swap')
  return request(RHEA_ONE_CLICK_QUOTE_URL, {
    method: 'POST',
    json: body,
    timeoutMs: 20000,
    maxBytes: 1024 * 1024,
    signal
  })
}
