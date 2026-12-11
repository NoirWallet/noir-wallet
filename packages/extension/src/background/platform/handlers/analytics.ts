import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const analyticsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/analytics',
    auth: 'none',
    action: 'event',
    chain: '',
    handler: 'platform/analytics|event|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'platform/analytics',
    auth: 'none',
    action: 'page-view',
    chain: '',
    handler: 'platform/analytics|page-view|',
    parsed: true,
    keepPayloadAction: false
  }
]
