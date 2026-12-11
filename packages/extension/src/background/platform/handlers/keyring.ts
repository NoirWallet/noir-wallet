import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const keyringRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/keyring/rpc',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'platform/keyring/rpc||',
    parsed: false,
    keepPayloadAction: false
  }
]
