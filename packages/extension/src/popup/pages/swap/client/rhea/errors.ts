import { classifyError, isRpcEndpointError } from '@/lib/errors'
import {
  getSwapQuoteFailureMessage,
  isSwapQuotePriceMoved,
  isSwapQuoteTimeout,
  readSwapErrorReason,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/services/swap/providers/rhea/quote-errors'

export class RheaSwapClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RheaSwapClientError'
  }
}

function isEvmNetworkUnavailable(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== 'EvmWalletClientError' || !('code' in error)) {
    return false
  }
  return (error as { code?: unknown }).code === 'network-unavailable'
}

export function getRheaSwapErrorMessage(error: unknown): string {
  if (isEvmNetworkUnavailable(error)) {
    return 'Could not reach the source network. Please try again shortly.'
  }
  if (isSwapQuotePriceMoved(error))
    return getSwapQuoteFailureMessage(error) ?? classifyError(error).userMessage
  if (!(error instanceof RheaSwapClientError)) return classifyError(error).userMessage
  if (error.message === 'RHEA Swap quote does not match its request') {
    return 'Swap quote details could not be verified. Get a new quote.'
  }
  if (error.message === 'RHEA Swap build does not match its quote') {
    return 'Swap transaction details differ from the quote. Get a new quote.'
  }
  if (error.message === 'RHEA Swap returned an invalid response') {
    return 'Swap provider returned an invalid quote. Try again.'
  }
  return (
    getSwapQuoteFailureMessage(error) ??
    classifyError(new Error(readSwapErrorReason(error.message))).userMessage
  )
}

export function getRheaSwapQuoteFailure(error: unknown): {
  message: string
  retryable: boolean
} {
  const specific = getSwapQuoteFailureMessage(error)
  if (isSwapQuoteTimeout(error) || (!specific && isRpcEndpointError(error))) {
    return { message: SWAP_QUOTE_DISPLAY_ERROR, retryable: true }
  }
  return {
    message: getRheaSwapErrorMessage(error),
    retryable:
      specific === 'Quote unavailable. Please try again.' ||
      (!specific && classifyError(error).retryable)
  }
}
