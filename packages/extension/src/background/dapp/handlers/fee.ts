import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const feeRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'dapp/fee',
    auth: 'none',
    action: 'tier',
    chain: '',
    handler: 'dapp/fee|tier|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'dapp/fee',
    auth: 'none',
    action: 'selection',
    chain: 'evm',
    handler: 'dapp/fee|selection|evm',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'dapp/fee',
    auth: 'none',
    action: 'previews',
    chain: 'evm',
    handler: 'dapp/fee|previews|evm',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'dapp/fee',
    auth: 'none',
    action: 'privacy',
    chain: 'evm',
    handler: 'dapp/fee|privacy|evm',
    parsed: false,
    keepPayloadAction: false
  }
]
