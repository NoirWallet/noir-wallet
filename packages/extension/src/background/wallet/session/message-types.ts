/** Session messages parsed by the trusted extension schema before the handler runs. */
export const SESSION_MESSAGE_TYPES = [
  'wallet/unlock||',
  'wallet/lock||',
  'wallet/auto-lock||',
  'wallet/state||',
  'wallet/initialization||'
] as const

export type SessionMessageType = (typeof SESSION_MESSAGE_TYPES)[number]
