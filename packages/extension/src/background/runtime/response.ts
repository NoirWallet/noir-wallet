type SendResponse = (response?: unknown) => void

export interface RuntimeSuccess {
  readonly ok: true
  readonly result: unknown
}

export interface RuntimeFailure {
  readonly ok: false
  readonly error: string
}

export type RuntimeReply = RuntimeSuccess | RuntimeFailure

function errorText(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (value instanceof Error && value.message.length > 0) return value.message
  if (
    value &&
    typeof value === 'object' &&
    'message' in value &&
    typeof value.message === 'string'
  ) {
    return value.message.length > 0 ? value.message : 'Request failed'
  }
  return 'Request failed'
}

/** Failure signal for the runtime dispatcher. A string payload remains a successful result. */
export function runtimeFailure(error: unknown): Error {
  if (error instanceof Error) return error
  if (typeof error === 'string' && error.length > 0) return new Error(error)
  return new Error(JSON.stringify(error))
}

/** Background-only reply. Handlers and the runtime entry use this instead of sendResponse. */
export function response(sendResponse: SendResponse, value: unknown): void {
  if (value instanceof Error) {
    sendResponse({ ok: false, error: errorText(value) })
    return
  }
  sendResponse({ ok: true, result: value === undefined ? null : value })
}

/** Reads a `{ ok, result | error }` reply. Callers that need a narrower error type should branch themselves. */
export function readRuntimeResult(
  value: unknown,
  invalidMessage = 'Invalid runtime response'
): unknown {
  if (!isRuntimeReply(value)) throw new Error(invalidMessage)
  if (!value.ok) throw new Error(value.error.length > 0 ? value.error : invalidMessage)
  return value.result
}

export function isRuntimeReply(value: unknown): value is RuntimeReply {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as { ok?: unknown; error?: unknown }
  if (record.ok === true) return true
  return record.ok === false && typeof record.error === 'string'
}

/**
 * Reads a background reply into the flat record existing callers already inspect.
 * The wire shape stays `{ ok, result }` or `{ ok, error }`.
 */
export function runtimeReplyRecord(value: unknown): Record<string, unknown> {
  if (!isRuntimeReply(value)) {
    return { success: false, error: 'Wallet Background returned an invalid response' }
  }
  if (!value.ok) return { success: false, error: value.error }
  if (value.result && typeof value.result === 'object' && !Array.isArray(value.result)) {
    return { success: true, ...(value.result as Record<string, unknown>) }
  }
  if (value.result == null) return { success: true }
  return { success: true, result: value.result }
}
