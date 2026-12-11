import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const clearInitRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/clear-init',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/clear-init||',
    parsed: false,
    keepPayloadAction: false
  }
]
