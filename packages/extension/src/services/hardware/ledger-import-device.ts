import {
  openLedgerApp,
  readLedgerOpenApp,
  withLedgerSession,
  type DiscoveredDevice,
  type LedgerTransport
} from '@/lib/ledger/device'
import {
  isLedgerDeviceLocked,
  ledgerApprovalReadFromError,
  type LedgerApprovalRead
} from './ledger-approval-status'

export type LedgerImportDeviceReady =
  | { status: 'ready' }
  | { status: 'locked' }
  | { status: 'wrong-app'; expectedApp: string }
  | { status: 'app-missing'; expectedApp: string }
  | { status: 'disconnected' }

function ledgerImportDeviceFromRead(read: LedgerApprovalRead): LedgerImportDeviceReady {
  switch (read.status) {
    case 'ready':
      return { status: 'ready' }
    case 'locked':
      return { status: 'locked' }
    case 'wrong-app':
      return { status: 'wrong-app', expectedApp: read.expectedApp }
    case 'app-missing':
      return { status: 'app-missing', expectedApp: read.expectedApp }
    case 'busy':
      // Busy is outside the import probe union. Treat as ready so the original
      // step fails with the busy error and the existing classifier keeps that copy.
      return { status: 'ready' }
    case 'disconnected':
    case 'needs-permission':
    case 'multiple-devices':
      return { status: 'disconnected' }
    default: {
      const unreachable: never = read
      return unreachable
    }
  }
}

function ledgerImportDeviceFromError(error: unknown, expectedApp: string): LedgerImportDeviceReady {
  if (isLedgerDeviceLocked(error)) return { status: 'locked' }
  return ledgerImportDeviceFromRead(ledgerApprovalReadFromError(error, expectedApp))
}

export async function probeLedgerImportDevice(input: {
  readonly transport: LedgerTransport
  readonly device: DiscoveredDevice
  readonly expectedApp: string
  readonly signal?: AbortSignal
}): Promise<LedgerImportDeviceReady> {
  input.signal?.throwIfAborted()
  try {
    return await withLedgerSession(
      { transport: input.transport, device: input.device, signal: input.signal },
      async ({ dmk, sessionId }) => {
        const app = await readLedgerOpenApp(dmk, sessionId)
        if (app.name !== input.expectedApp) {
          return { status: 'wrong-app', expectedApp: input.expectedApp }
        }
        return { status: 'ready' }
      }
    )
  } catch (error) {
    input.signal?.throwIfAborted()
    return ledgerImportDeviceFromError(error, input.expectedApp)
  }
}

export async function ensureLedgerImportApp(input: {
  readonly transport: LedgerTransport
  readonly device: DiscoveredDevice
  readonly expectedApp: string
  readonly openIfNeeded: boolean
  readonly signal?: AbortSignal
  readonly onInteraction?: (interaction: string) => void
}): Promise<LedgerImportDeviceReady> {
  const first = await probeLedgerImportDevice(input)
  if (first.status !== 'wrong-app' || !input.openIfNeeded) return first
  input.onInteraction?.('confirm-open-app')
  try {
    await withLedgerSession(
      { transport: input.transport, device: input.device, signal: input.signal },
      async ({ dmk, sessionId }) => {
        await openLedgerApp(dmk, sessionId, input.expectedApp, input.signal, input.onInteraction, 0)
      }
    )
  } catch (error) {
    input.signal?.throwIfAborted()
    const mapped = ledgerImportDeviceFromError(error, input.expectedApp)
    // Open/verify failures are often unmapped and would look like a disconnect.
    // Re-read the device so a still-closed app stays wrong-app.
    if (mapped.status === 'locked' || mapped.status === 'app-missing') {
      return mapped
    }
  }
  return probeLedgerImportDevice(input)
}
