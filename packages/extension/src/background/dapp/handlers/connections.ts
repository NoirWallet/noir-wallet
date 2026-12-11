import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const connectionsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'list',
    chain: '',
    handler: 'dapp/connections|list|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'current-tab',
    chain: '',
    handler: 'dapp/connections|current-tab|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'networks',
    chain: 'evm',
    handler: 'dapp/connections|networks|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'network',
    chain: 'evm',
    handler: 'dapp/connections|network|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'execution-mode',
    chain: '',
    handler: 'dapp/connections|execution-mode|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'set-execution-mode',
    chain: '',
    handler: 'dapp/connections|set-execution-mode|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'incognito',
    chain: '',
    handler: 'dapp/connections|incognito|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'incognito-complete',
    chain: '',
    handler: 'dapp/connections|incognito-complete|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'connect',
    chain: '',
    handler: 'dapp/connections|connect|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'dapp/connections',
    auth: 'none',
    action: 'disconnect',
    chain: '',
    handler: 'dapp/connections|disconnect|',
    parsed: true,
    keepPayloadAction: false
  }
]
