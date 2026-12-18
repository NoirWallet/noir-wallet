import {
  discoverLedger,
  listPermittedLedgerDevices,
  openLedgerApp,
  readLedgerOpenApp,
  withLedgerSession,
  type DiscoveredDevice,
  type LedgerTransport
} from '@/lib/ledger/device'
import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import type { LedgerDeviceSigningResponse } from '@/core/keyring/protocol/ledger-signing'
import {
  classifyLedgerSignFailure,
  ledgerInteractionReviewsPayload,
  type LedgerApprovalRead,
  type LedgerSignOutcome
} from './ledger-approval-status'
import { isLedgerTransportUnavailable, selectSilentLedgerDevice } from './ledger-sign-link'
import { loadLedgerSigningView, signLedgerDeviceRequest } from './ledger-signing-client'

const SESSION_LOCK = 'noir-ledger-device-session'

const ACCOUNT_MISMATCH = [
  'Connected Ledger does not match the approved EVM account',
  'Connected Ledger does not match the approved Bitcoin account',
  'Connected Ledger Bitcoin address does not match',
  'Ledger Bitcoin public account mismatch',
  'Ledger Solana public key does not match the registered account',
  'Ledger NEAR public key does not match the registered account'
]

export async function ledgerApprovalSessionBusy(): Promise<boolean> {
  if (!navigator.locks?.query) return false
  const snapshot = await navigator.locks.query()
  return snapshot.held?.some(lock => lock.name === SESSION_LOCK) ?? false
}

function collectErrorFields(error: unknown): {
  readonly text: string
  readonly codes: Set<string>
} {
  const parts: string[] = []
  const codes = new Set<string>()
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      parts.push(value)
      return
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      codes.add(String(value).toLowerCase())
      return
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    const record = value as Record<string, unknown>
    for (const key of ['name', '_tag', 'message']) {
      if (typeof record[key] === 'string') parts.push(record[key])
    }
    for (const key of ['errorCode', 'statusCode', 'code']) {
      const code = record[key]
      if (typeof code === 'string' || typeof code === 'number')
        codes.add(String(code).toLowerCase())
    }
    for (const key of ['cause', 'originalError', 'err']) visit(record[key])
  }
  visit(error)
  return { text: parts.join('\n'), codes }
}

function readFromError(error: unknown, expectedApp: string): LedgerApprovalRead {
  if (isHardwareDeviceSelectionCancelled(error)) return { status: 'needs-permission' }
  const { text, codes } = collectErrorFields(error)
  if (
    codes.has('5515') ||
    codes.has('6982') ||
    /SecurityStatusNotSatisfiedError|LockedDeviceError/i.test(text)
  ) {
    return { status: 'locked' }
  }
  if (codes.has('6901') || /\bDeviceBusyError\b/.test(text)) return { status: 'busy' }
  if (codes.has('6807') || /OpenAppCommandError|Unknown application name/i.test(text)) {
    return { status: 'app-missing', expectedApp }
  }
  if (isLedgerTransportUnavailable(error)) return { status: 'disconnected' }
  return { status: 'disconnected' }
}

async function readConnectedApp(
  transport: LedgerTransport,
  device: DiscoveredDevice,
  expectedApp: string,
  signal?: AbortSignal
): Promise<LedgerApprovalRead> {
  try {
    return await withLedgerSession({ transport, device, signal }, async ({ dmk, sessionId }) => {
      const app = await readLedgerOpenApp(dmk, sessionId)
      if (app.name !== expectedApp) return { status: 'wrong-app', expectedApp }
      return { status: 'ready' }
    })
  } catch (error) {
    return readFromError(error, expectedApp)
  }
}

export async function probeLedgerApprovalDevice(input: {
  readonly transport: LedgerTransport
  readonly expectedApp: string
  readonly signal?: AbortSignal
  readonly requestChooser: boolean
}): Promise<{ readonly read: LedgerApprovalRead; readonly device?: DiscoveredDevice }> {
  input.signal?.throwIfAborted()
  if (input.requestChooser) {
    try {
      const device = await discoverLedger(input.transport, input.signal)
      const read = await readConnectedApp(input.transport, device, input.expectedApp, input.signal)
      return { read, device }
    } catch (error) {
      return { read: readFromError(error, input.expectedApp) }
    }
  }
  const devices = await listPermittedLedgerDevices(input.transport, input.signal)
  if (devices.length === 0) return { read: { status: 'needs-permission' } }
  const device = selectSilentLedgerDevice(devices)
  if (!device) return { read: { status: 'multiple-devices' } }
  const read = await readConnectedApp(input.transport, device, input.expectedApp, input.signal)
  return { read, device }
}

export async function openLedgerApprovalApp(input: {
  readonly transport: LedgerTransport
  readonly device?: DiscoveredDevice
  readonly expectedApp: string
  readonly signal?: AbortSignal
}): Promise<LedgerApprovalRead> {
  let device = input.device
  if (!device) {
    const listed = await listPermittedLedgerDevices(input.transport, input.signal)
    device = selectSilentLedgerDevice(listed) ?? undefined
    if (!device) {
      return listed.length > 1 ? { status: 'multiple-devices' } : { status: 'needs-permission' }
    }
  }
  try {
    return await withLedgerSession(
      { transport: input.transport, device, signal: input.signal },
      async ({ dmk, sessionId }) => {
        await openLedgerApp(dmk, sessionId, input.expectedApp, input.signal)
        return { status: 'ready' }
      }
    )
  } catch (error) {
    return readFromError(error, input.expectedApp)
  }
}

export function ledgerApprovalSignOutcome(
  error: unknown,
  input: { readonly reviewedPayload: boolean; readonly expectedApp: string }
): LedgerSignOutcome {
  const name = error instanceof Error ? error.name : undefined
  if (name === 'LedgerBlindSigningDisabledError' || name === 'LedgerEthereumDataRejectedError') {
    return classifyLedgerSignFailure({
      errorName: name,
      statusWord: 0x6a80,
      reviewedPayload: false,
      blindSigningBit: name === 'LedgerBlindSigningDisabledError' ? 0 : 'failed',
      expectedApp: input.expectedApp
    })
  }
  const { text, codes } = collectErrorFields(error)
  const statusWord = codes.has('6985') ? 0x6985 : codes.has('5501') ? 5501 : undefined
  return classifyLedgerSignFailure({
    statusWord,
    reviewedPayload: input.reviewedPayload,
    transportLost: isLedgerTransportUnavailable(error),
    locked:
      codes.has('5515') ||
      codes.has('6982') ||
      /SecurityStatusNotSatisfiedError|LockedDeviceError/i.test(text),
    busy: codes.has('6901') || /\bDeviceBusyError\b/.test(text),
    appMissing: codes.has('6807') || /OpenAppCommandError|Unknown application name/i.test(text),
    wrongApp:
      /Unable to verify the Ledger .+ app/i.test(text) ||
      /Open the .+ App on your Ledger/.test(text),
    accountMismatch: ACCOUNT_MISMATCH.some(item => text.includes(item)),
    expectedApp: input.expectedApp,
    message: error instanceof Error ? error.message : 'Ledger signing failed'
  })
}

export async function signLedgerApprovalPayload(input: {
  readonly requestId: string
  readonly transport: LedgerTransport
  readonly device?: DiscoveredDevice
  readonly expectedApp: string
  readonly signal?: AbortSignal
  readonly onInteraction?: (interaction: string) => void
}): Promise<
  { readonly response: LedgerDeviceSigningResponse } | { readonly outcome: LedgerSignOutcome }
> {
  let reviewedPayload = false
  try {
    const view = await loadLedgerSigningView({ requestId: input.requestId })
    const device =
      input.device ??
      selectSilentLedgerDevice(await listPermittedLedgerDevices(input.transport, input.signal))
    if (!device) {
      const missing = new Error('Ledger device disconnected')
      missing.name = 'NetworkError'
      throw missing
    }
    const response = await signLedgerDeviceRequest(view.request, {
      transport: input.transport,
      device,
      signal: input.signal,
      onInteraction: interaction => {
        if (ledgerInteractionReviewsPayload(interaction)) reviewedPayload = true
        input.onInteraction?.(interaction)
      }
    })
    return { response }
  } catch (error) {
    return {
      outcome: ledgerApprovalSignOutcome(error, {
        reviewedPayload,
        expectedApp: input.expectedApp
      })
    }
  }
}
