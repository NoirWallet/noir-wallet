import type { MessageKey } from '@/i18n/translator'
import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import {
  LEDGER_ACTION_REFUSED_MESSAGE,
  LEDGER_DEVICE_BUSY_MESSAGE,
  LEDGER_SELECTION_CANCELLED_MESSAGE,
  ledgerUserErrorMessage
} from '@/lib/ledger/user-error'
import { collectLedgerApprovalErrorFields, isLedgerDeviceLocked } from './ledger-approval-status'
import type { LedgerImportDeviceReady } from './ledger-import-device'
import { isLedgerTransportUnavailable } from './ledger-sign-link'

export type LedgerImportRecovery =
  | 'retry-step'
  | 'reconnect'
  | 'back-to-chains'
  | 'reselect'
  | 'none'
  | 'open-app'
  | 'unlock'

export type LedgerImportNotice = {
  messageKey: MessageKey
  values?: Readonly<Record<string, string>>
  recovery: LedgerImportRecovery
}

const DISCONNECT_TAGS = new Set([
  'DeviceDisconnectedWhileSendingError',
  'DeviceDisconnectedBeforeSendingApdu',
  'DisconnectError',
  'ReconnectionFailedError'
])

const TIMEOUT_TAGS = new Set(['SendApduTimeoutError', 'SendCommandTimeoutError', 'TimeoutError'])

const WRONG_DEVICE =
  /Connected Ledger does not match|Ledger Bitcoin public account mismatch|Ledger (?:Solana|NEAR) public key does not match|Ledger Bitcoin address does not match/i

const ACCOUNT_CHANGED = /Ledger account changed\. Select the account again\./

function notice(
  messageKey: MessageKey,
  recovery: LedgerImportRecovery,
  values?: Readonly<Record<string, string>>
): LedgerImportNotice {
  return values ? { messageKey, values, recovery } : { messageKey, recovery }
}

function visitLedgerImportError(
  error: unknown,
  visit: (fields: { readonly tag: string; readonly text: string; readonly name: string }) => void
): void {
  const seen = new Set<object>()
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      visit({ tag: '', text: value, name: '' })
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const fields = value as Record<string, unknown>
    visit({
      tag: typeof fields._tag === 'string' ? fields._tag : '',
      text: typeof fields.message === 'string' ? fields.message : '',
      name: typeof fields.name === 'string' ? fields.name : ''
    })
    for (const key of ['cause', 'originalError', 'err']) walk(fields[key])
  }
  walk(error)
}

function ledgerImportAppName(error: unknown): string | undefined {
  let appName: string | undefined
  const seen = new Set<object>()
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value) || appName) return
    seen.add(value)
    const fields = value as Record<string, unknown>
    if (typeof fields.ledgerAppName === 'string' && fields.ledgerAppName.trim()) {
      appName = fields.ledgerAppName.trim()
      return
    }
    for (const key of ['cause', 'originalError', 'err']) walk(fields[key])
  }
  walk(error)
  return appName
}

function isDisconnectTag(error: unknown): boolean {
  let matched = false
  visitLedgerImportError(error, ({ tag, text, name }) => {
    if (DISCONNECT_TAGS.has(tag) || DISCONNECT_TAGS.has(name)) matched = true
    if (
      /unknown device/i.test(text) ||
      /unknown device/i.test(name) ||
      /unknown device/i.test(tag)
    ) {
      matched = true
    }
  })
  return matched
}

function isTimeoutFailure(error: unknown): boolean {
  let matched = false
  visitLedgerImportError(error, ({ tag, text, name }) => {
    if (TIMEOUT_TAGS.has(tag) || TIMEOUT_TAGS.has(name)) matched = true
    if (/timed?\s*out/i.test(text) && !/gatt connect timed out/i.test(text)) matched = true
  })
  return matched
}

function isWrongApp(text: string): boolean {
  return (
    /Unable to verify the Ledger .+ app/i.test(text) || /Open the .+ App on your Ledger/.test(text)
  )
}

function missingAppNotice(appName: string | undefined): LedgerImportNotice {
  return appName
    ? notice('hardware.ledgerAppMissing', 'retry-step', { app: appName })
    : notice('hardware.ledgerAppMissingGeneric', 'retry-step')
}

function lostStatusNotice(appName: string | undefined): LedgerImportNotice {
  return appName
    ? notice('hardware.ledgerLostStatusApp', 'retry-step', { app: appName })
    : notice('hardware.ledgerLostStatus', 'retry-step')
}

/** Map a Ledger import failure to user copy and the recovery the page should run. */
export function classifyLedgerImportError(error: unknown): LedgerImportNotice {
  if (isHardwareDeviceSelectionCancelled(error)) {
    return notice('hardware.noLedgerSelected', 'none')
  }

  const { text } = collectLedgerApprovalErrorFields(error)
  const appName = ledgerImportAppName(error)

  if (/Ledger Nano S is not supported/i.test(text)) {
    return notice('hardware.nanoSUnsupported', 'none')
  }
  if (/Ledger Wallet already exists|already imported/i.test(text)) {
    return notice('hardware.alreadyImported', 'none')
  }
  if (WRONG_DEVICE.test(text)) {
    return notice('hardware.ledgerSameDeviceMissing', 'back-to-chains')
  }
  if (ACCOUNT_CHANGED.test(text)) {
    return notice('hardware.ledgerAccountChanged', 'reselect')
  }

  const known = ledgerUserErrorMessage(error)
  if (known === LEDGER_SELECTION_CANCELLED_MESSAGE) {
    return notice('hardware.noLedgerSelected', 'none')
  }
  if (known === LEDGER_ACTION_REFUSED_MESSAGE) {
    return notice('hardware.ledgerActionRefused', 'retry-step')
  }
  if (known === LEDGER_DEVICE_BUSY_MESSAGE) {
    return notice('hardware.ledgerBusy', 'retry-step')
  }
  if (known?.includes('is not installed on this Ledger')) {
    return missingAppNotice(appName)
  }
  if (known?.includes('did not finish this request')) {
    return lostStatusNotice(appName)
  }

  if (isLedgerDeviceLocked(error)) {
    return notice('hardware.unlockLedgerRetry', 'unlock')
  }
  if (isLedgerTransportUnavailable(error) || isDisconnectTag(error)) {
    return notice('hardware.ledgerDisconnected', 'reconnect')
  }
  if (isTimeoutFailure(error)) {
    return notice('hardware.ledgerNoResponse', 'retry-step')
  }
  if (isWrongApp(text)) {
    return appName
      ? notice('hardware.openLedgerAppRetry', 'open-app', { app: appName })
      : notice('hardware.ledgerImportFailed', 'retry-step')
  }
  return notice('hardware.ledgerImportFailed', 'retry-step')
}

/** Classify an import failure after a device probe. 6985 stays ambiguous until then. */
export function classifyLedgerImportFailure(
  error: unknown,
  probe?: LedgerImportDeviceReady
): LedgerImportNotice {
  if (probe?.status === 'locked') {
    return notice('hardware.unlockLedgerRetry', 'unlock')
  }
  if (probe?.status === 'wrong-app') {
    return notice('hardware.openLedgerAppRetry', 'open-app', { app: probe.expectedApp })
  }
  if (probe?.status === 'app-missing') {
    return missingAppNotice(probe.expectedApp)
  }
  if (probe?.status === 'disconnected') {
    return notice('hardware.ledgerDisconnected', 'reconnect')
  }
  return classifyLedgerImportError(error)
}
