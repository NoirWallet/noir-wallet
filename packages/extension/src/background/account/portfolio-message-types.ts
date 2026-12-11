/** Portfolio and token messages parsed by the trusted extension schema before the handler runs. */
export const PORTFOLIO_MESSAGE_TYPES = [
  'account/assets||',
  'account/bitcoin-balances||',
  'account||',
  'account/user||',
  'account/assets/managed||',
  'account/assets/inspect||',
  'account/assets/add||',
  'account/assets/enable-intents||',
  'account/assets/remove||',
  'account/assets/hidden||'
] as const

export type PortfolioMessageType = (typeof PORTFOLIO_MESSAGE_TYPES)[number]
