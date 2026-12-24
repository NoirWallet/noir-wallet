const EVENT_CHAINS = ['zcash', 'evm', 'bitcoin', 'solana', 'near', 'multichain'] as const
const EVENT_NAMES = [
  'accountsChanged',
  'accountCapabilitiesChanged',
  'chainChanged',
  'networkChanged',
  'connect',
  'disconnect',
  'wallet_sessionChanged'
] as const

export interface NoirRuntimeEventMessage {
  readonly type: 'NOIR_EVENT'
  readonly chainId: (typeof EVENT_CHAINS)[number]
  readonly eventName: (typeof EVENT_NAMES)[number]
  readonly data: unknown
}

export type ProviderChain = NoirRuntimeEventMessage['chainId'] | 'shield'

export function isProviderEvent(value: unknown): value is NoirRuntimeEventMessage {
  if (!value || typeof value !== 'object' || !('data' in value)) return false
  const { type, chainId, eventName } = value as Record<string, unknown>
  return (
    type === 'NOIR_EVENT' &&
    EVENT_CHAINS.some(chain => chain === chainId) &&
    EVENT_NAMES.some(name => name === eventName) &&
    (eventName !== 'accountCapabilitiesChanged' || chainId === 'solana')
  )
}
