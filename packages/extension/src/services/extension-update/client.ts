import { parseExtensionUpdateState } from '@/core/extension-update/policy'
import {
  EXTENSION_UPDATE_STORAGE_KEY,
  type ExtensionUpdateApplyResult,
  type ExtensionUpdateCheckResult,
  type ExtensionUpdateMessage,
  type ExtensionUpdateState
} from '@/core/extension-update/types'
import { isRuntimeRecord } from '@/lib/runtime-message-security'

const checkStatuses: readonly ExtensionUpdateCheckResult['status'][] = [
  'current',
  'waiting',
  'preparing',
  'throttled',
  'failed',
  'ready'
]
const applyStatuses: readonly ExtensionUpdateApplyResult['status'][] = [
  'restarting',
  'unavailable',
  'failed'
]

export async function readExtensionUpdateState(): Promise<ExtensionUpdateState | null> {
  const installedVersion = chrome.runtime.getManifest().version
  try {
    const stored = await chrome.storage.local.get(EXTENSION_UPDATE_STORAGE_KEY)
    return parseExtensionUpdateState(stored[EXTENSION_UPDATE_STORAGE_KEY], installedVersion)
  } catch (error) {
    console.warn('[Update] Failed to read extension update state:', error)
    return null
  }
}

export function subscribeToExtensionUpdateState(
  onChange: (state: ExtensionUpdateState | null) => void
): () => void {
  const installedVersion = chrome.runtime.getManifest().version
  const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (areaName !== 'local') return
    const change = changes[EXTENSION_UPDATE_STORAGE_KEY]
    if (change) onChange(parseExtensionUpdateState(change.newValue, installedVersion))
  }
  chrome.storage.onChanged.addListener(listener)
  return () => chrome.storage.onChanged.removeListener(listener)
}

export async function refreshExtensionUpdateNotice(): Promise<void> {
  try {
    const result: unknown = await chrome.runtime.sendMessage({
      type: 'REFRESH_EXTENSION_UPDATE'
    } satisfies ExtensionUpdateMessage)
    if (!isRuntimeRecord(result) || result.success !== true) {
      throw new Error('Invalid or unsuccessful update notice refresh')
    }
  } catch (error) {
    console.warn('[Update] Failed to request update notice refresh:', error)
  }
}

async function requestUpdateStatus<Status extends string>(
  message: ExtensionUpdateMessage,
  statuses: readonly Status[]
): Promise<{ status: Status | 'failed' }> {
  try {
    const result: unknown = await chrome.runtime.sendMessage(message)
    if (isRuntimeRecord(result)) {
      return { status: statuses.find(status => status === result.status) ?? 'failed' }
    }
  } catch {
    return { status: 'failed' }
  }
  return { status: 'failed' }
}

export function requestExtensionUpdateCheck(): Promise<ExtensionUpdateCheckResult> {
  return requestUpdateStatus({ type: 'CHECK_EXTENSION_UPDATE' }, checkStatuses)
}

export function requestExtensionUpdateApply(version: string): Promise<ExtensionUpdateApplyResult> {
  return requestUpdateStatus({ type: 'APPLY_EXTENSION_UPDATE', version }, applyStatuses)
}
