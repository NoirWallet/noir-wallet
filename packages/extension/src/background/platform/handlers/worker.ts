import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const workerRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/worker/rpc',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'platform/worker/rpc||',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'platform/worker/tx-outcome',
    auth: 'none',
    action: '',
    chain: 'zcash',
    handler: 'platform/worker/tx-outcome||zcash',
    parsed: false,
    keepPayloadAction: false
  }
]
