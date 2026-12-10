import { ANALYTICS_EVENTS, type AnalyticsEventName } from '@/lib/analytics/constants'
import type { TrackOptions } from '@/lib/analytics/types'

export interface SwapShieldAnalytics {
  readonly events: Pick<typeof ANALYTICS_EVENTS, 'SWAP_COMPLETED'>
  track(name: AnalyticsEventName, options?: TrackOptions): void
}
