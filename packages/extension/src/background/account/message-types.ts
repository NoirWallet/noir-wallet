/** Account messages parsed by the trusted extension schema before the handler runs. */
export const ACCOUNT_MESSAGE_TYPES = [
  'bitcoin/identity||',
  'bitcoin/address-type||',
  'receive/targets||',
  'network/list||',
  'network/selection||',
  'wallet/created||',
  'wallet/rename||',
  'wallet/remove||',
  'wallet/reset||',
  'account/inspect-zcash-history||',
  'account/add||',
  'account/switch||',
  'account/remove||',
  'account/rename||',
  'account/pin||',
  'account/hide||',
  'account/switched||'
] as const

export type AccountMessageType = (typeof ACCOUNT_MESSAGE_TYPES)[number]
