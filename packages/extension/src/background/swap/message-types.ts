/** Swap messages validated by their handlers. The dispatcher does not parse these. */
export const SWAP_SESSION_MESSAGE_TYPES = [
  'swap/combined-evm|start|',
  'swap/combined-evm|get|',
  'swap/continuation|save|',
  'swap/continuation|get|',
  'swap/continuation|continue|',
  'swap/continuation|clear|',
  'swap/intents|register|',
  'swap/intents|get|'
] as const

/** Swap messages parsed by the trusted extension schema before the handler runs. */
export const SWAP_TRUSTED_MESSAGE_TYPES = [
  'swap/tokens||',
  'swap/rhea-tokens||',
  'swap/quote|rhea|',
  'swap/quote|best|',
  'swap/quote|select|',
  'swap/quote|prepare|',
  'swap/evm|plan|',
  'swap/signature|plan|evm',
  'swap/signature|prepare|evm',
  'swap/signature|confirm|evm',
  'swap/signature|cancel|evm',
  'swap/solana|prepare|',
  'swap/solana|confirm|',
  'swap/solana|cancel|',
  'swap/near|prepare|',
  'swap/near|native-hold|',
  'swap/near|network-fee|',
  'swap/near|confirm|',
  'swap/near|cancel|',
  'swap/submission|record|',
  'swap/submission|report|',
  'swap/submission|status|',
  'swap/submission|discard|',
  'swap/submission|monitor|',
  'swap/refresh-assets||'
] as const

export type SwapSessionMessageType = (typeof SWAP_SESSION_MESSAGE_TYPES)[number]
export type SwapTrustedMessageType = (typeof SWAP_TRUSTED_MESSAGE_TYPES)[number]
