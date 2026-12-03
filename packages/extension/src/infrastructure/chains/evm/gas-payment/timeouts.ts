/** Single source for sponsored-transfer deadlines. Popup callers add the padding themselves. */

export const EVM_GAS_WORKER_READ_TIMEOUT_MS = 8_000
export const EVM_GAS_WORKER_BUILD_TIMEOUT_MS = 12_000
export const EVM_GAS_WORKER_SEND_TIMEOUT_MS = 20_000
export const EVM_GAS_BACKGROUND_FETCH_MARGIN_MS = 2_000

export const EVM_GAS_QUOTE_TIMEOUT_MS = 15_000
export const EVM_GAS_PREPARE_TIMEOUT_MS = 20_000
export const EVM_GAS_REVIEW_REFRESH_TIMEOUT_MS = 12_000
export const EVM_GAS_CONFIRM_FRESHNESS_TIMEOUT_MS = 10_000
export const EVM_GAS_SEND_TIMEOUT_MS = 25_000
export const EVM_GAS_POPUP_TIMEOUT_PADDING_MS = 5_000

export const EVM_GAS_RETRY_LIMIT = 1
export const EVM_GAS_RETRY_BACKOFF_MIN_MS = 300
export const EVM_GAS_RETRY_BACKOFF_MAX_MS = 800
export const EVM_GAS_RETRY_AFTER_CAP_MS = 2_000

export const EVM_GAS_CIRCUIT_FAILURES = 3
export const EVM_GAS_CIRCUIT_WINDOW_MS = 120_000
export const EVM_GAS_CIRCUIT_COOLDOWN_MS = 60_000

export const EVM_GAS_REVIEW_TTL_MS = 5 * 60_000
export const EVM_GAS_VALID_UNTIL_MARGIN_MS = 30_000
export const EVM_GAS_CONFIRM_RENEW_THRESHOLD_MS = 20_000
export const EVM_GAS_UNCERTAIN_LOOKUP_MS = 5_000
export const EVM_GAS_STATUS_MISS_GRACE_MS = 2 * 60_000

export type EvmGasWorkerMethodClass = 'read' | 'build' | 'send'

const READ_METHODS = new Set([
  'pimlico_getUserOperationGasPrice',
  'pimlico_getTokenQuotes',
  'eth_getUserOperationReceipt',
  'pimlico_getUserOperationStatus'
])

const BUILD_METHODS = new Set([
  'pm_getPaymasterStubData',
  'eth_estimateUserOperationGas',
  'pm_getPaymasterData'
])

export function evmGasWorkerMethodClass(method: string): EvmGasWorkerMethodClass | null {
  if (method === 'eth_sendUserOperation') return 'send'
  if (READ_METHODS.has(method)) return 'read'
  if (BUILD_METHODS.has(method)) return 'build'
  return null
}

export function evmGasWorkerBudgetMs(methodClass: EvmGasWorkerMethodClass): number {
  if (methodClass === 'read') return EVM_GAS_WORKER_READ_TIMEOUT_MS
  if (methodClass === 'build') return EVM_GAS_WORKER_BUILD_TIMEOUT_MS
  return EVM_GAS_WORKER_SEND_TIMEOUT_MS
}

/** One background fetch waits for the worker budget plus the fixed margin. */
export function evmGasBackgroundFetchTimeoutMs(methodClass: EvmGasWorkerMethodClass): number {
  return evmGasWorkerBudgetMs(methodClass) + EVM_GAS_BACKGROUND_FETCH_MARGIN_MS
}
