export const EVM_GAS_PAYMENT_ERROR_CODES = Object.freeze([
  'gas-quote-unavailable',
  'gas-quote-timeout',
  'gas-fee-changed',
  'gas-quote-expired',
  'gas-payment-degraded',
  'gas-payment-unavailable',
  'gas-payment-pending',
  'user-operation-uncertain',
  'insufficient-token-balance',
  'worker-policy-rejected',
  'review-changed',
  'account-rejected',
  'AA21',
  'AA23',
  'AA33',
  'AA34',
  'AA51'
] as const)

export type EvmGasPaymentErrorCode = (typeof EVM_GAS_PAYMENT_ERROR_CODES)[number]

const AA_CODES = new Set<EvmGasPaymentErrorCode>(['AA21', 'AA23', 'AA33', 'AA34', 'AA51'])

export function isEvmGasPaymentErrorCode(value: string): value is EvmGasPaymentErrorCode {
  return (EVM_GAS_PAYMENT_ERROR_CODES as readonly string[]).includes(value)
}

export class EvmGasPaymentError extends Error {
  readonly code: EvmGasPaymentErrorCode
  readonly retryable: boolean
  readonly review?: unknown

  constructor(
    code: EvmGasPaymentErrorCode,
    message: string,
    options?: { readonly retryable?: boolean; readonly review?: unknown }
  ) {
    super(message)
    this.name = 'EvmGasPaymentError'
    this.code = code
    this.retryable = options?.retryable ?? false
    this.review = options?.review
  }
}

export class GasWorkerError extends Error {
  readonly kind:
    | 'timeout'
    | 'network'
    | 'unavailable'
    | 'policy'
    | 'aa'
    | 'insufficient-token'
    | 'degraded'
  readonly retryable: boolean
  readonly aaCode?: 'AA21' | 'AA23' | 'AA33' | 'AA34' | 'AA51'
  readonly retryAfterMs?: number

  constructor(
    kind: GasWorkerError['kind'],
    message: string,
    options?: {
      readonly retryable?: boolean
      readonly aaCode?: GasWorkerError['aaCode']
      readonly retryAfterMs?: number
    }
  ) {
    super(message)
    this.name = 'GasWorkerError'
    this.kind = kind
    this.retryable = options?.retryable ?? false
    this.aaCode = options?.aaCode
    this.retryAfterMs = options?.retryAfterMs
  }
}

export function aaCodeFromMessage(
  message: string
): 'AA21' | 'AA23' | 'AA33' | 'AA34' | 'AA51' | null {
  const match = /\b(AA21|AA23|AA33|AA34|AA51)\b/.exec(message)
  return match ? (match[1] as 'AA21' | 'AA23' | 'AA33' | 'AA34' | 'AA51') : null
}

export function isInsufficientTokenMessage(message: string): boolean {
  return /insufficient[^.]{0,40}(token|balance|funds)|transfer amount exceeds balance|erc-?20:\s*insufficient/i.test(
    message
  )
}

export function mapWorkerError(error: GasWorkerError): EvmGasPaymentError {
  if (error.kind === 'degraded') {
    return new EvmGasPaymentError('gas-payment-degraded', 'USDC fee payment is unavailable.', {
      retryable: false
    })
  }
  if (error.kind === 'aa' && error.aaCode && AA_CODES.has(error.aaCode)) {
    return new EvmGasPaymentError(error.aaCode, 'The fee payment was rejected.')
  }
  if (error.kind === 'insufficient-token') {
    return new EvmGasPaymentError(
      'insufficient-token-balance',
      'Not enough of the fee token for the network fee.'
    )
  }
  if (error.kind === 'policy') {
    return new EvmGasPaymentError('worker-policy-rejected', 'USDC fee payment was rejected.')
  }
  if (error.kind === 'timeout') {
    return new EvmGasPaymentError('gas-quote-timeout', 'Request timed out.', { retryable: true })
  }
  if (!error.retryable) {
    return new EvmGasPaymentError('gas-payment-unavailable', 'USDC fee payment is unavailable.')
  }
  return new EvmGasPaymentError('gas-quote-unavailable', 'USDC fee quote unavailable.', {
    retryable: true
  })
}
