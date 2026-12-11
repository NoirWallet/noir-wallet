import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const reconcileRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/reconcile',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/reconcile||',
    parsed: false,
    keepPayloadAction: false
  }
]
