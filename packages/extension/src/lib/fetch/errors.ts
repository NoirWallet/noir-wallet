import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { TRANSPORT_INCOMPLETE_ERROR, TRANSPORT_UNAVAILABLE_ERROR } from '@/core/transport/protocol'

const REQUEST_FAILED = 'Could not complete the request over the private network.'
const SUBMISSION_UNKNOWN = 'Submission not confirmed. Check Activity before trying again.'
export const TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE =
  'Could not reach the private network. Try again, or turn off private routing in Settings.'
export const TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE =
  'Private broadcast did not complete. Check Activity before trying again.'

function* causes(error: unknown) {
  const seen = new Set<Error>()
  while (error instanceof Error && !seen.has(error)) {
    yield error
    seen.add(error)
    error = error.cause
  }
}

export class FetchError extends Error {
  readonly retryable: boolean
  readonly delivery: 'unsent' | 'unknown'
  readonly userMessage?: string

  protected constructor(
    readonly code: 'http' | 'timeout' | 'too-large' | 'transport',
    message: string,
    options?: ErrorOptions & { delivery?: 'unsent' | 'unknown' }
  ) {
    super(message, options)
    this.name = 'FetchError'
    this.delivery = options?.delivery ?? 'unknown'
    this.retryable = code !== 'transport'
    if (code === 'transport') this.userMessage = message
  }

  static transport(
    delivery: 'unsent' | 'unknown',
    options?: ErrorOptions & { submission?: boolean }
  ) {
    const message =
      delivery === 'unknown' && options?.submission ? SUBMISSION_UNKNOWN : REQUEST_FAILED
    return new FetchError('transport', message, { ...options, delivery })
  }

  static canRetry(error: unknown): boolean {
    for (const cause of causes(error)) {
      if ('retryable' in cause && cause.retryable === false) return false
    }
    return true
  }
}

export class FetchTimeoutError extends FetchError {
  constructor(timeoutMs: number) {
    super('timeout', `Request timed out after ${timeoutMs}ms`)
    this.name = 'FetchTimeoutError'
  }
}

export class FetchResponseTooLargeError extends FetchError {
  constructor(maxBytes: number) {
    super('too-large', `Response exceeds ${maxBytes} bytes`)
    this.name = 'FetchResponseTooLargeError'
  }
}

export class FetchHttpError extends FetchError {
  constructor(
    readonly status: number,
    readonly statusText: string,
    readonly detail?: string,
    readonly retryAfter?: string
  ) {
    super('http', `HTTP ${status}: ${detail || statusText || 'Request failed'}`)
    this.name = 'FetchHttpError'
  }
}

export function classifyRequestFailure(error: unknown) {
  for (const cause of causes(error)) {
    if (cause instanceof FetchError && cause.userMessage) {
      return { userMessage: cause.userMessage, retryable: cause.retryable }
    }
  }
  const message = error instanceof Error ? error.message : error
  if (message === REQUEST_FAILED || message === SUBMISSION_UNKNOWN) {
    return { userMessage: message, retryable: false }
  }
  if (!PRIVATE_TRANSPORT.available || typeof message !== 'string') return null
  if (message.includes(TRANSPORT_INCOMPLETE_ERROR)) {
    return { userMessage: TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE, retryable: false }
  }
  if (
    message.includes(TRANSPORT_UNAVAILABLE_ERROR) ||
    message === TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE
  ) {
    return { userMessage: TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE, retryable: true }
  }
  return null
}
