import type { RuntimeRouteSpec } from '@/background/runtime/bind'

export const transferRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'estimate-fee',
    chain: 'evm',
    handler: 'network/transfer|estimate-fee|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'estimate-contract-fee',
    chain: 'evm',
    handler: 'network/transfer|estimate-contract-fee|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare',
    chain: 'evm',
    handler: 'network/transfer|prepare|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare-contract',
    chain: 'evm',
    handler: 'network/transfer|prepare-contract|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'allowance',
    chain: 'evm',
    handler: 'network/transfer|allowance|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'cancel',
    chain: 'evm',
    handler: 'network/transfer|cancel|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'speed-up',
    chain: 'evm',
    handler: 'network/transfer|speed-up|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'estimate-replacement-fee',
    chain: 'evm',
    handler: 'network/transfer|estimate-replacement-fee|evm',
    parsed: true,
    keepPayloadAction: false,
    restoreActionFrom: 'replacement'
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'estimate-nonce-fee',
    chain: 'evm',
    handler: 'network/transfer|estimate-nonce-fee|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'nonce',
    chain: 'evm',
    handler: 'network/transfer|nonce|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare-nonce',
    chain: 'evm',
    handler: 'network/transfer|prepare-nonce|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'pending',
    chain: 'evm',
    handler: 'network/transfer|pending|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'approve',
    chain: 'evm',
    handler: 'network/transfer|approve|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'keystone-sign',
    chain: 'evm',
    handler: 'network/transfer|keystone-sign|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'keystone-submit',
    chain: 'evm',
    handler: 'network/transfer|keystone-submit|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'reject',
    chain: 'evm',
    handler: 'network/transfer|reject|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'resume',
    chain: 'evm',
    handler: 'network/transfer|resume|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'confirmation',
    chain: 'evm',
    handler: 'network/transfer|confirmation|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare',
    chain: 'bitcoin',
    handler: 'network/transfer|prepare|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'pending',
    chain: 'bitcoin',
    handler: 'network/transfer|pending|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'approve',
    chain: 'bitcoin',
    handler: 'network/transfer|approve|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'keystone-sign',
    chain: 'bitcoin',
    handler: 'network/transfer|keystone-sign|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'keystone-submit',
    chain: 'bitcoin',
    handler: 'network/transfer|keystone-submit|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'reject',
    chain: 'bitcoin',
    handler: 'network/transfer|reject|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'resume',
    chain: 'bitcoin',
    handler: 'network/transfer|resume|bitcoin',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare',
    chain: 'solana',
    handler: 'network/transfer|prepare|solana',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'pending',
    chain: 'solana',
    handler: 'network/transfer|pending|solana',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'approve',
    chain: 'solana',
    handler: 'network/transfer|approve|solana',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'reject',
    chain: 'solana',
    handler: 'network/transfer|reject|solana',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'resume',
    chain: 'solana',
    handler: 'network/transfer|resume|solana',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'prepare',
    chain: 'near',
    handler: 'network/transfer|prepare|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'pending',
    chain: 'near',
    handler: 'network/transfer|pending|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'approve',
    chain: 'near',
    handler: 'network/transfer|approve|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'reject',
    chain: 'near',
    handler: 'network/transfer|reject|near',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'network/transfer',
    auth: 'session',
    action: 'resume',
    chain: 'near',
    handler: 'network/transfer|resume|near',
    parsed: true,
    keepPayloadAction: false
  }
]
