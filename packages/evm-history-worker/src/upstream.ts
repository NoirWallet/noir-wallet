export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'UpstreamError'
  }
}

export async function withDeadline<Result>(
  caller: AbortSignal,
  milliseconds: number,
  read: (signal: AbortSignal) => Promise<Result>
): Promise<Result> {
  const deadline = new AbortController()
  const signal = AbortSignal.any([caller, deadline.signal])
  const timer = setTimeout(() => deadline.abort(), milliseconds)
  try {
    signal.throwIfAborted()
    const result = await read(signal)
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (caller.aborted) throw new UpstreamError(499, 'Request cancelled')
    if (deadline.signal.aborted) throw new UpstreamError(504, 'History request timed out')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function retryAfterMs(value: string | null): number {
  const minimum = 60_000
  if (!value || value.length > 128) return minimum
  const trimmed = value.trim()
  const milliseconds = /^\d+$/.test(trimmed)
    ? Number(trimmed) * 1_000
    : Date.parse(trimmed) - Date.now()
  return Number.isSafeInteger(milliseconds) && Number.isSafeInteger(Date.now() + milliseconds)
    ? Math.max(minimum, milliseconds)
    : minimum
}
