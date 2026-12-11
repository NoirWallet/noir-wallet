import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const signResultRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/sign-result',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'hardware/sign-result||',
    parsed: false,
    keepPayloadAction: false
  }
]
