import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const logRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/log',
    auth: 'none',
    action: 'worker',
    chain: '',
    handler: 'platform/log|worker|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'platform/log',
    auth: 'none',
    action: 'forward',
    chain: '',
    handler: 'platform/log|forward|',
    parsed: true,
    keepPayloadAction: false
  }
]
