/** Client-facing worker failure. Messages stay generic and must not include upstream URLs or secrets. */
export class GasWorkerError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfter?: string

  constructor(status: number, code: string, message: string, retryAfter?: string) {
    super(message)
    this.name = 'GasWorkerError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

export function policyError(message: string): GasWorkerError {
  return new GasWorkerError(403, 'policy-rejected', message)
}
