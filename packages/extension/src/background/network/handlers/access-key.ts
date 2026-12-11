import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const accessKeyRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'list',
    chain: 'near',
    handler: 'network/access-key|list|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'draft-create',
    chain: 'near',
    handler: 'network/access-key|draft-create|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'draft-discard',
    chain: 'near',
    handler: 'network/access-key|draft-discard|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'add',
    chain: 'near',
    handler: 'network/access-key|add|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'import',
    chain: 'near',
    handler: 'network/access-key|import|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'verify-password',
    chain: 'near',
    handler: 'network/access-key|verify-password|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'import-hardware',
    chain: 'near',
    handler: 'network/access-key|import-hardware|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'add-hardware',
    chain: 'near',
    handler: 'network/access-key|add-hardware|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'export',
    chain: 'near',
    handler: 'network/access-key|export|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'export-phrase',
    chain: 'near',
    handler: 'network/access-key|export-phrase|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'wallet-phrase',
    chain: 'near',
    handler: 'network/access-key|wallet-phrase|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'set-primary',
    chain: 'near',
    handler: 'network/access-key|set-primary|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'revoke',
    chain: 'near',
    handler: 'network/access-key|revoke|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/access-key',
    auth: 'session',
    action: 'op-status',
    chain: 'near',
    handler: 'network/access-key|op-status|near',
    parsed: true,
    keepPayloadAction: false
  }
]
