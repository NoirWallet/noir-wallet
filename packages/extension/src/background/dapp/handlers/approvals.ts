import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const approvalsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'dapp/approvals',
    auth: 'none',
    action: 'pending',
    chain: '',
    handler: 'dapp/approvals|pending|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/approvals',
    auth: 'none',
    action: 'estimate-fee',
    chain: '',
    handler: 'dapp/approvals|estimate-fee|',
    parsed: true,
    keepPayloadAction: false
  }
]
