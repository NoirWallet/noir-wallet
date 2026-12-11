/** Market messages parsed by the trusted extension schema before the handler runs. */
export const MARKET_MESSAGE_TYPES = [
  'token/icon||',
  'price/refresh||',
  'assets/market/history||'
] as const

export type MarketMessageType = (typeof MARKET_MESSAGE_TYPES)[number]
