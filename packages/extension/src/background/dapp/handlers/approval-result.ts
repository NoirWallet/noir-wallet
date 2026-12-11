import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const approvalResultRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'dapp/approval-result',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'dapp/approval-result||',
    parsed: false,
    keepPayloadAction: false
  }
]
