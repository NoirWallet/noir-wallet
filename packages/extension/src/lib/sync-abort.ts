import { request } from '@/lib/runtime-request'
import { withTimeout } from './async-utils'
import {
  hasExactRuntimeKeys,
  isRuntimeRecord,
  isTrustedExtensionSender
} from './runtime-message-security'

const SYNC_CONTROL_TIMEOUT_MS = 5_000

const offscreenAbortWallets = new Set<string>()

export function registerOffscreenSyncAbortListener(): void {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
      !isRuntimeRecord(message) ||
      message.type !== 'network/sync' ||
      (message.action !== 'abort-wallet' && message.action !== 'clear-abort')
    ) {
      return false
    }
    if (!isTrustedExtensionSender(sender, chrome.runtime.id)) {
      sendResponse({ error: 'Unauthorized sync control sender' })
      return true
    }
    if (
      !hasExactRuntimeKeys(message, ['type', 'action', 'walletId']) ||
      typeof message.walletId !== 'string' ||
      message.walletId.length === 0
    ) {
      sendResponse({ error: 'Invalid sync control message' })
      return true
    }

    if (message.action === 'abort-wallet') {
      offscreenAbortWallets.add(message.walletId)
      sendResponse({ success: true })
      return true
    }
    offscreenAbortWallets.delete(message.walletId)
    sendResponse({ success: true })
    return true
  })
}

export function isSyncAbortRequested(walletId: string): boolean {
  return offscreenAbortWallets.has(walletId)
}

export async function signalSyncAbort(walletId: string): Promise<void> {
  try {
    await withTimeout(
      request({ type: 'network/sync', action: 'abort-wallet', walletId }),
      SYNC_CONTROL_TIMEOUT_MS,
      'Sync abort'
    )
  } catch {
    /* offscreen may not be ready, or a listener kept the channel open */
  }
}

export async function clearSyncAbort(walletId: string): Promise<void> {
  try {
    await withTimeout(
      request({ type: 'network/sync', action: 'clear-abort', walletId }),
      SYNC_CONTROL_TIMEOUT_MS,
      'Sync abort clear'
    )
  } catch {
    /* offscreen may not be ready, or a listener kept the channel open */
  }
}

export class SyncAbortedError extends Error {
  constructor(walletId: string) {
    super(`Sync aborted for wallet ${walletId}`)
    this.name = 'SyncAbortedError'
  }
}
