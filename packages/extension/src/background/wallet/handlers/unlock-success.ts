import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const unlockSuccessRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/unlock-success',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/unlock-success||',
    parsed: false,
    keepPayloadAction: false
  }
]
