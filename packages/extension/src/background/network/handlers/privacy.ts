import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const privacyRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'options',
    chain: '',
    handler: 'network/privacy|options|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'enabled',
    chain: '',
    handler: 'network/privacy|enabled|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'set-enabled',
    chain: '',
    handler: 'network/privacy|set-enabled|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'nym-enabled',
    chain: '',
    handler: 'network/privacy|nym-enabled|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'nym-route',
    chain: '',
    handler: 'network/privacy|nym-route|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'set-nym',
    chain: '',
    handler: 'network/privacy|set-nym|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'prewarm',
    chain: '',
    handler: 'network/privacy|prewarm|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'tunnel-status',
    chain: '',
    handler: 'network/privacy|tunnel-status|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'node-status',
    chain: '',
    handler: 'network/privacy|node-status|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'select-node',
    chain: '',
    handler: 'network/privacy|select-node|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'add-node',
    chain: '',
    handler: 'network/privacy|add-node|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/privacy',
    auth: 'none',
    action: 'remove-node',
    chain: '',
    handler: 'network/privacy|remove-node|',
    parsed: true,
    keepPayloadAction: false
  }
]
