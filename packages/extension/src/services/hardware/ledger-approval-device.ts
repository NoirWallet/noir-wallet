import {
  discoverLedger,
  listPermittedLedgerDevices,
  openLedgerApp,
  readLedgerOpenApp,
  withLedgerSession,
  type DiscoveredDevice,
  type LedgerTransport
} from '@/lib/ledger/device'
import type { LedgerDeviceSigningResponse } from '@/core/keyring/protocol/ledger-signing'
import {
  ledgerApprovalOpenAppAttempt,
  ledgerApprovalReadFromError,
  ledgerApprovalSignOutcome,
  ledgerInteractionReviewsPayload,
  type LedgerApprovalRead,
  type LedgerOpenAppAttempt,
  type LedgerSignOutcome
} from './ledger-approval-status'
import { selectSilentLedgerDevice } from './ledger-sign-link'
import { loadLedgerSigningView, signLedgerDeviceRequest } from './ledger-signing-client'

export { ledgerApprovalReadFromError, ledgerApprovalSignOutcome }

const SESSION_LOCK = 'noir-ledger-device-session'

export async function ledgerApprovalSessionBusy(): Promise<boolean> {
  if (!navigator.locks?.query) return false
  const snapshot = await navigator.locks.query()
  return snapshot.held?.some(lock => lock.name === SESSION_LOCK) ?? false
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
    return ledgerApprovalReadFromError(error, expectedApp)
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
      return { read: ledgerApprovalReadFromError(error, input.expectedApp) }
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
}): Promise<LedgerOpenAppAttempt> {
  let device = input.device
  if (!device) {
    const listed = await listPermittedLedgerDevices(input.transport, input.signal)
    device = selectSilentLedgerDevice(listed) ?? undefined
    if (!device) {
      return {
        read: listed.length > 1 ? { status: 'multiple-devices' } : { status: 'needs-permission' },
        refused: false
      }
    }
  }
  try {
    return await withLedgerSession(
      { transport: input.transport, device, signal: input.signal },
      async ({ dmk, sessionId }) => {
        await openLedgerApp(dmk, sessionId, input.expectedApp, input.signal, undefined, 0)
        return { read: { status: 'ready' }, refused: false }
      }
    )
  } catch (error) {
    return ledgerApprovalOpenAppAttempt(error, input.expectedApp)
  }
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
