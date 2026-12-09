import { ANALYTICS_EVENTS, sendAnalyticsEvent, type TrackOptions } from '@/lib/analytics'

export function sendSwapOrTransferSubmitted(
  isTransferAnalyticsFlow: boolean,
  submitBase: TrackOptions,
  details: {
    readonly idempotencyKey?: string
    readonly extra: Record<string, unknown>
  }
): void {
  sendAnalyticsEvent(
    isTransferAnalyticsFlow ? ANALYTICS_EVENTS.SEND_SUBMITTED : ANALYTICS_EVENTS.SWAP_SUBMITTED,
    {
      ...submitBase,
      hasTransaction: 1,
      ...(details.idempotencyKey === undefined ? {} : { idempotencyKey: details.idempotencyKey }),
      extra: {
        ...submitBase.extra,
        ...details.extra
      }
    }
  )
}

export function sendSwapDepositBroadcast(submitBase: TrackOptions, quoteHandle: string): void {
  sendAnalyticsEvent(ANALYTICS_EVENTS.SWAP_DEPOSIT_SENT, {
    ...submitBase,
    collector: { ...submitBase.collector, settlement: 'broadcast' },
    hasTransaction: 1,
    idempotencyKey: `rhea-initiated:${quoteHandle}`
  })
}
