import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const syncRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/sync',
    auth: 'none',
    action: 'state',
    chain: '',
    handler: 'network/sync|state|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'start',
    chain: '',
    handler: 'network/sync|start|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'abort',
    chain: '',
    handler: 'network/sync|abort|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'abort-wallet',
    chain: '',
    handler: 'network/sync|abort-wallet|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'clear-abort',
    chain: '',
    handler: 'network/sync|clear-abort|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'tx',
    chain: '',
    handler: 'network/sync|tx|',
    parsed: true,
    keepPayloadAction: false,
    restoreActionFrom: 'operation'
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'rpc-changed',
    chain: '',
    handler: 'network/sync|rpc-changed|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/sync',
    auth: 'none',
    action: 'progress',
    chain: '',
    handler: 'network/sync|progress|',
    parsed: true,
    keepPayloadAction: false
  }
]
