import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const namedAccountRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/named-account',
    auth: 'session',
    action: 'check',
    chain: 'near',
    handler: 'network/named-account|check|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/named-account',
    auth: 'session',
    action: 'create',
    chain: 'near',
    handler: 'network/named-account|create|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/named-account',
    auth: 'session',
    action: 'status',
    chain: 'near',
    handler: 'network/named-account|status|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/named-account',
    auth: 'session',
    action: 'abandon',
    chain: 'near',
    handler: 'network/named-account|abandon|near',
    parsed: true,
    keepPayloadAction: false
  }
]
