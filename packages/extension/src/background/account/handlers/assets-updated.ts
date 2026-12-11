import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const assetsUpdatedRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/assets/updated',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/assets/updated||',
    parsed: false,
    keepPayloadAction: false
  }
]
