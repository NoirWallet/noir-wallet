export interface UnknownPaymentOutcome {
  readonly status: 'unknown'
  readonly txid?: string
}

/** The payment may have been sent, so a site must not treat this error as a failed payment. */
export class ZcashPaymentOutcomeUnknownError extends Error {
  readonly code = -32603
  readonly data: UnknownPaymentOutcome

  constructor(message: string, txid?: string) {
    super(message)
    this.name = 'ZcashPaymentOutcomeUnknownError'
    this.data = Object.freeze({ status: 'unknown', ...(txid === undefined ? {} : { txid }) })
  }
}
