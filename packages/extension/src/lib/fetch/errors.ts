import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { english, type Translator } from '@/i18n/translator'
import { TRANSPORT_INCOMPLETE_ERROR, TRANSPORT_UNAVAILABLE_ERROR } from '@/core/transport/protocol'

const REQUEST_FAILED = english('errors.privateRequest')
const SUBMISSION_UNKNOWN = english('errors.submissionUnknown')
export const TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE = english('errors.privateUnavailable')
export const TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE = english('errors.privateIncomplete')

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

export function classifyRequestFailure(error: unknown, t: Translator = english) {
  let message = error instanceof Error ? error.message : error
  for (const cause of causes(error)) {
    if (cause instanceof FetchError && cause.userMessage) {
      message = cause.userMessage
      break
    }
  }
  if (message === REQUEST_FAILED || message === SUBMISSION_UNKNOWN) {
    return {
      userMessage: t(
        message === SUBMISSION_UNKNOWN ? 'errors.submissionUnknown' : 'errors.privateRequest'
      ),
      retryable: false
    }
  }
  if (!PRIVATE_TRANSPORT.available || typeof message !== 'string') return null
  if (
    message.includes(TRANSPORT_INCOMPLETE_ERROR) ||
    message === TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE
  ) {
    return { userMessage: t('errors.privateIncomplete'), retryable: false }
  }
  if (
    message.includes(TRANSPORT_UNAVAILABLE_ERROR) ||
    message === TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE
  ) {
    return { userMessage: t('errors.privateUnavailable'), retryable: true }
  }
  return null
}
