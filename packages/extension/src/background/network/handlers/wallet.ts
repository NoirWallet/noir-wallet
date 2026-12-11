import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const walletRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'resync',
    chain: 'zcash',
    handler: 'network/wallet|resync|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'block-by-time',
    chain: 'zcash',
    handler: 'network/wallet|block-by-time|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'block-time',
    chain: 'zcash',
    handler: 'network/wallet|block-time|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'birthday',
    chain: 'zcash',
    handler: 'network/wallet|birthday|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'fee-quote',
    chain: 'zcash',
    handler: 'network/wallet|fee-quote|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'estimate-fee',
    chain: 'zcash',
    handler: 'network/wallet|estimate-fee|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'estimate-max',
    chain: 'zcash',
    handler: 'network/wallet|estimate-max|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'estimate-shield-fee',
    chain: 'zcash',
    handler: 'network/wallet|estimate-shield-fee|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'wait-ready',
    chain: 'zcash',
    handler: 'network/wallet|wait-ready|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'rotate-address',
    chain: 'zcash',
    handler: 'network/wallet|rotate-address|zcash',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/wallet',
    auth: 'none',
    action: 'set-address',
    chain: 'zcash',
    handler: 'network/wallet|set-address|zcash',
    parsed: true,
    keepPayloadAction: false
  }
]
