export const COMBINED_EVM_SWAP_MESSAGE_TYPES = [
  'START_COMBINED_EVM_SWAP',
  'GET_COMBINED_EVM_SWAP'
] as const

export const SWAP_APPROVAL_CONTINUATION_MESSAGE_TYPES = [
  'SAVE_SWAP_APPROVAL_CONTINUATION',
  'GET_SWAP_APPROVAL_CONTINUATION',
  'CONTINUE_SWAP_AFTER_APPROVAL',
  'CLEAR_SWAP_APPROVAL_CONTINUATION'
] as const

export const RHEA_SWAP_MESSAGE_TYPES = [
  'GET_RHEA_SWAP_TOKENS',
  'QUOTE_RHEA_SWAP',
  'QUOTE_BEST_SWAP',
  'SELECT_RHEA_SWAP_ROUTE',
  'PREPARE_RHEA_SWAP',
  'GET_RHEA_SWAP_EVM_PLAN',
  'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN',
  'PREPARE_RHEA_SWAP_EVM_SIGNATURE',
  'CONFIRM_RHEA_SWAP_EVM_SIGNATURE',
  'CANCEL_RHEA_SWAP_EVM_SIGNATURE',
  'PREPARE_RHEA_SWAP_SOLANA',
  'CONFIRM_RHEA_SWAP_SOLANA',
  'CANCEL_RHEA_SWAP_SOLANA',
  'PREPARE_RHEA_SWAP_NEAR',
  'READ_RHEA_SWAP_NEAR_NATIVE_HOLD',
  'READ_RHEA_SWAP_NEAR_NETWORK_FEE',
  'CONFIRM_RHEA_SWAP_NEAR',
  'CANCEL_RHEA_SWAP_NEAR',
  'RECORD_RHEA_SWAP_SUBMISSION',
  'REPORT_RHEA_SWAP_SUBMISSION',
  'GET_RHEA_SWAP_ORDER_STATUS',
  'DISCARD_RHEA_SWAP'
] as const

export const SWAP_CATALOG_MESSAGE_TYPES = ['GET_SWAP_TOKEN_CATALOG'] as const

export const RHEA_SWAP_MONITOR_MESSAGE_TYPES = ['START_RHEA_SWAP_MONITOR'] as const

export const SWAP_SESSION_MESSAGE_TYPES = [
  ...COMBINED_EVM_SWAP_MESSAGE_TYPES,
  ...SWAP_APPROVAL_CONTINUATION_MESSAGE_TYPES
] as const

export const SWAP_TRUSTED_MESSAGE_TYPES = [
  ...SWAP_CATALOG_MESSAGE_TYPES,
  ...RHEA_SWAP_MESSAGE_TYPES,
  ...RHEA_SWAP_MONITOR_MESSAGE_TYPES
] as const

export const SWAP_MESSAGE_TYPES = [
  ...SWAP_SESSION_MESSAGE_TYPES,
  ...SWAP_TRUSTED_MESSAGE_TYPES
] as const

export type SwapMessageType = (typeof SWAP_MESSAGE_TYPES)[number]

function includes(types: readonly string[], value: string): boolean {
  return types.includes(value)
}

export function isSwapMessageType(value: string): value is SwapMessageType {
  return includes(SWAP_MESSAGE_TYPES, value)
}

export function isCombinedEvmSwapMessageType(value: string): boolean {
  return includes(COMBINED_EVM_SWAP_MESSAGE_TYPES, value)
}

export function isSwapApprovalContinuationMessageType(value: string): boolean {
  return includes(SWAP_APPROVAL_CONTINUATION_MESSAGE_TYPES, value)
}

export function isRheaSwapMessageType(value: string): boolean {
  return includes(RHEA_SWAP_MESSAGE_TYPES, value)
}

export function isSwapCatalogMessageType(value: string): boolean {
  return includes(SWAP_CATALOG_MESSAGE_TYPES, value)
}

export function isRheaSwapMonitorMessageType(value: string): boolean {
  return includes(RHEA_SWAP_MONITOR_MESSAGE_TYPES, value)
}

export function isSwapSessionMessageType(value: string): boolean {
  return includes(SWAP_SESSION_MESSAGE_TYPES, value)
}

export function isSwapTrustedMessageType(value: string): boolean {
  return includes(SWAP_TRUSTED_MESSAGE_TYPES, value)
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null
}

/** Keeps the listener's existing loose message shape. Schema checks stay in the trusted parser. */
export function readSwapRuntimeMessage(
  message: unknown
): (Readonly<Record<string, unknown>> & { readonly type: string }) | null {
  const body = record(message)
  if (!body || typeof body.type !== 'string' || !isSwapMessageType(body.type)) return null
  return body as Readonly<Record<string, unknown>> & { readonly type: string }
}
