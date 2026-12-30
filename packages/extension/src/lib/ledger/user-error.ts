import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'

const LEDGER_APP_NAME_FIELD = 'ledgerAppName'
const MISSING_APP_MESSAGE =
  'The app for this chain is not installed on this Ledger. Install it in Ledger Wallet, then try again.'
export const LEDGER_ACTION_REFUSED_MESSAGE =
  'The action was cancelled on your Ledger. Try again and approve it on the device.'
export const LEDGER_DEVICE_BUSY_MESSAGE =
  'Your Ledger is busy with another screen. Close it on the device, then try again.'
export const LEDGER_SELECTION_CANCELLED_MESSAGE =
  'No Ledger was selected. Choose your device to continue.'

function isLedgerAppLabel(value: string): boolean {
  return value.length > 0 && value.length <= 40 && /^[\w][\w .+-]*$/.test(value)
}

/** App the current Ledger operation opens, when that operation identifies one. */
export function ledgerOperationAppName(operation: string): string | undefined {
  const opened = /^open_app:(.+)$/.exec(operation)?.[1]?.trim()
  const label = opened
    ? opened
    : operation.startsWith('zcash_')
      ? 'Zcash'
      : operation.startsWith('evm_')
        ? 'Ethereum'
        : /solana/i.test(operation)
          ? 'Solana'
          : undefined
  return label && isLedgerAppLabel(label) ? label : undefined
}

export function attachLedgerOperationApp(error: Error, operation: string): void {
  const appName = ledgerOperationAppName(operation)
  if (!appName) return
  // Device errors do not name the app. Keep this off the diagnostic field list.
  Object.defineProperty(error, LEDGER_APP_NAME_FIELD, { value: appName })
}

function isStatusCode(value: unknown, code: string): boolean {
  return value === code || value === Number(code)
}

function isMissingAppText(message: string): boolean {
  return /OpenAppCommandError(?:\/6807)?|\berrorCode=6807\b|Unknown application name/i.test(message)
}

function isActionRefusedText(message: string): boolean {
  return /ActionRefusedError(?:\/5501)?|\berrorCode=5501\b|Action refused on device/i.test(message)
}

function isAppRejectedText(message: string): boolean {
  return (
    /(?:Eth|Zcash)AppCommandError\/6985/.test(message) ||
    /Ledger NEAR app rejected the request \(0x6985\)/i.test(message)
  )
}

function isDeviceBusyText(message: string): boolean {
  return (
    /\berrorCode=6901\b/.test(message) ||
    /\bDeviceBusyError\b/.test(message) ||
    /Ledger NEAR app rejected the request \(0x6901\)/i.test(message)
  )
}

function isLostStatusText(message: string): boolean {
  return /No error in final state|No error or signature available/.test(message)
}

function isAppRejected(fields: Record<string, unknown>): boolean {
  return (
    ((fields._tag === 'EthAppCommandError' || fields._tag === 'ZcashAppCommandError') &&
      isStatusCode(fields.errorCode, '6985')) ||
    isNearAppStatus(fields, '6985')
  )
}

function isNearAppBusy(fields: Record<string, unknown>): boolean {
  return isNearAppStatus(fields, '6901')
}

/** NEAR APDU failures carry statusCode plus the app rejection sentence. */
function isNearAppStatus(fields: Record<string, unknown>, code: '6985' | '6901'): boolean {
  return (
    typeof fields.message === 'string' &&
    new RegExp(`Ledger NEAR app rejected the request \\(0x${code}\\)`, 'i').test(fields.message) &&
    isStatusCode(fields.statusCode, code)
  )
}

function readAppName(value: unknown): string | undefined {
  return typeof value === 'string' && isLedgerAppLabel(value.trim()) ? value.trim() : undefined
}

function missingAppMessage(appName: string | undefined): string {
  return appName
    ? `The ${appName} app is not installed on this Ledger. Install it in Ledger Wallet, then try again.`
    : MISSING_APP_MESSAGE
}

function lostStatusMessage(appName: string | undefined): string {
  return appName
    ? `The ${appName} app did not finish this request. Unlock your Ledger, keep ${appName} open, and try again.`
    : 'Your Ledger did not finish this request. Unlock the device, keep the correct app open, and try again.'
}

/**
 * Short copy for a dismissed browser device chooser, a missing Ledger app
 * (6807), a refusal on the device (5501, Ethereum/Zcash 6985, or NEAR 6985),
 * a device still showing another screen (6901, DeviceBusyError, or NEAR 6901),
 * or a signing result that says "No error in final state" or "No error or
 * signature available". Returns null for any other failure.
 */
export function ledgerUserErrorMessage(error: unknown): string | null {
  if (isHardwareDeviceSelectionCancelled(error)) return LEDGER_SELECTION_CANCELLED_MESSAGE
  const seen = new Set<object>()
  let appName: string | undefined
  let missingApp = false
  let actionRefused = false
  let deviceBusy = false
  let lostStatus = false

  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (isMissingAppText(value)) missingApp = true
      if (isActionRefusedText(value) || isAppRejectedText(value)) actionRefused = true
      if (isDeviceBusyText(value)) deviceBusy = true
      if (isLostStatusText(value)) lostStatus = true
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const fields = value as Record<string, unknown>
    appName ??= readAppName(fields[LEDGER_APP_NAME_FIELD])
    if (fields._tag === 'OpenAppCommandError' || isStatusCode(fields.errorCode, '6807'))
      missingApp = true
    if (
      fields._tag === 'ActionRefusedError' ||
      isStatusCode(fields.errorCode, '5501') ||
      isAppRejected(fields)
    )
      actionRefused = true
    if (
      fields._tag === 'DeviceBusyError' ||
      isStatusCode(fields.errorCode, '6901') ||
      isNearAppBusy(fields)
    )
      deviceBusy = true
    if (typeof fields.message === 'string') {
      if (isMissingAppText(fields.message)) missingApp = true
      if (isActionRefusedText(fields.message) || isAppRejectedText(fields.message))
        actionRefused = true
      if (isDeviceBusyText(fields.message)) deviceBusy = true
      if (isLostStatusText(fields.message)) lostStatus = true
    }
    for (const key of ['cause', 'originalError', 'err']) visit(fields[key])
  }

  visit(error)
  if (missingApp) return missingAppMessage(appName)
  if (actionRefused) return LEDGER_ACTION_REFUSED_MESSAGE
  if (deviceBusy) return LEDGER_DEVICE_BUSY_MESSAGE
  if (lostStatus) return lostStatusMessage(appName)
  return null
}
