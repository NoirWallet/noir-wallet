import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const requestRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'dapp/request',
    auth: 'content',
    action: '',
    chain: '',
    handler: 'dapp/request||',
    parsed: false,
    keepPayloadAction: false
  }
]
