import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const votingRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/voting',
    auth: 'session',
    action: 'run',
    chain: 'zcash',
    handler: 'network/voting|run|zcash',
    parsed: false,
    keepPayloadAction: false,
    restoreActionFrom: 'operation'
  }
]
