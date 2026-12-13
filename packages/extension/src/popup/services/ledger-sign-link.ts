import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import { getDiagnosticErrorDetails } from '@/lib/logger'

export type LedgerSignLinkStatus = 'checking' | 'ready' | 'manual'

const ACCOUNT_MISMATCH = 'Connected Ledger does not match the approved EVM account'

const TRANSPORT_TAGS = new Set([
  'OpeningConnectionError',
  'ConnectionOpeningError',
  'UnknownDeviceError',
  'NoAccessibleDeviceError',
  'NetworkError',
  'NotFoundError',
  'NotAllowedError',
  'SecurityError'
])

const DECISION_TAGS = new Set(['ActionRefusedError', 'OpenAppCommandError', 'DeviceBusyError'])

/** One already-permitted device can reconnect without the browser chooser. */
export function selectSilentLedgerDevice<T>(devices: readonly T[]): T | null {
  if (devices.length !== 1) return null
  const device = devices[0]
  return device === undefined ? null : device
}

export function ledgerSignConfirmPresentation(
  status: LedgerSignLinkStatus,
  blocked: boolean
): {
  readonly label: string | undefined
  readonly loading: boolean
  readonly action: 'wait' | 'sign' | 'manual' | 'blocked'
} {
  if (blocked) return { label: undefined, loading: false, action: 'blocked' }
  switch (status) {
    case 'checking':
      return { label: 'Connect Ledger', loading: true, action: 'wait' }
    case 'ready':
      return { label: undefined, loading: false, action: 'sign' }
    case 'manual':
      return { label: 'Connect Ledger', loading: false, action: 'manual' }
    default: {
      const unreachable: never = status
      throw new Error(`Unknown Ledger sign link status: ${String(unreachable)}`)
    }
  }
}

function isStatusCode(value: unknown, code: string): boolean {
  return value === code || value === Number(code)
}

function isTransportLossText(value: string): boolean {
  return (
    TRANSPORT_TAGS.has(value) ||
    value.includes('GATT connect timed out') ||
    value.includes('Ledger GATT service not found') ||
    /device\s*disconnected/i.test(value) ||
    /no longer available/i.test(value) ||
    /\bNetworkError\b/.test(value)
  )
}

function isDeviceDecisionText(value: string): boolean {
  return (
    DECISION_TAGS.has(value) ||
    value.includes(ACCOUNT_MISMATCH) ||
    /(?:Eth|Zcash)AppCommandError\/6985/.test(value)
  )
}

function isAppRejection(fields: Record<string, unknown>): boolean {
  return (
    (fields._tag === 'EthAppCommandError' || fields._tag === 'ZcashAppCommandError') &&
    isStatusCode(fields.errorCode, '6985')
  )
}

function isDeviceDecision(fields: Record<string, unknown>): boolean {
  if (isAppRejection(fields)) return true
  if (
    isStatusCode(fields.errorCode, '5501') ||
    isStatusCode(fields.errorCode, '6807') ||
    isStatusCode(fields.errorCode, '6901')
  ) {
    return true
  }
  return [fields.name, fields._tag, fields.message].some(
    value => typeof value === 'string' && isDeviceDecisionText(value)
  )
}

function isTransportLoss(fields: Record<string, unknown>): boolean {
  return [fields.name, fields._tag, fields.message].some(
    value => typeof value === 'string' && isTransportLossText(value)
  )
}

/** Open or connect loss. Device refusal, a missing app, and a busy device stay false. */
export function isLedgerTransportUnavailable(error: unknown): boolean {
  if (isHardwareDeviceSelectionCancelled(error)) return false
  let unavailable = false
  let deviceDecision = false
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (isDeviceDecisionText(value)) deviceDecision = true
      if (isTransportLossText(value)) unavailable = true
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const fields = value as Record<string, unknown>
    if (isDeviceDecision(fields)) deviceDecision = true
    if (isTransportLoss(fields)) unavailable = true
    for (const key of ['cause', 'originalError', 'err']) visit(fields[key])
  }
  visit(getDiagnosticErrorDetails(error))
  return unavailable && !deviceDecision
}
