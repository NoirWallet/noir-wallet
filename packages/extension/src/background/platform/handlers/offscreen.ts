import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const offscreenRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/offscreen/ready',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'platform/offscreen/ready||',
    parsed: false,
    keepPayloadAction: false
  }
]
