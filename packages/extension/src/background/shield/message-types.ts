/** Shield messages parsed by the trusted extension schema before the handler runs. */
export const SHIELD_MESSAGE_TYPES = [
  'shield/account|balances|',
  'shield/account|receive-targets|',
  'shield/funding|estimate|',
  'shield/funding|prepare|',
  'shield/account|confirm|',
  'shield/account|operation|',
  'shield/account|cancel|',
  'shield/funding|extension|'
] as const

export type ShieldMessageType = (typeof SHIELD_MESSAGE_TYPES)[number]

/** Native ZEC Intents messages parsed by the trusted extension schema before the handler runs. */
export const NATIVE_ZEC_INTENTS_MESSAGE_TYPES = [
  'shield/native-zec|prepare|',
  'shield/native-zec|get|',
  'shield/native-zec|status|',
  'shield/native-zec|cancel|'
] as const

export type NativeZecIntentsMessageType = (typeof NATIVE_ZEC_INTENTS_MESSAGE_TYPES)[number]
