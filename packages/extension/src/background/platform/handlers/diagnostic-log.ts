import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const diagnosticLogRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/diagnostic-log',
    auth: 'none',
    action: 'append',
    chain: '',
    handler: 'platform/diagnostic-log|append|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'platform/diagnostic-log',
    auth: 'none',
    action: 'export',
    chain: '',
    handler: 'platform/diagnostic-log|export|',
    parsed: true,
    keepPayloadAction: false
  }
]
