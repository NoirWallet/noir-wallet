import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const displayModeRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/display-mode',
    auth: 'none',
    action: 'get',
    chain: '',
    handler: 'platform/display-mode|get|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'platform/display-mode',
    auth: 'none',
    action: 'set',
    chain: '',
    handler: 'platform/display-mode|set|',
    parsed: true,
    keepPayloadAction: false
  }
]
