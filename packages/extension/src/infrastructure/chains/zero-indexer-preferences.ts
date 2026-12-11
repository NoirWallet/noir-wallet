import { request } from '@/lib/runtime-request'
import { isRuntimeReply, runtimeReplyRecord } from '@/background/runtime/response'
import { parseZeroIndexerRuntimeOptions, type ZeroIndexerOptions } from '@/core/zcash/zero-indexer'
import {
  decodePersistedWalletSettings,
  SETTINGS_STORAGE_KEY,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/lib/wallet-settings-storage'
import type { Network } from '@/types'

export const ZERO_INDEXER_NODES_STORAGE_KEY = 'zero_indexer_nodes_v1'
export const ZERO_INDEXER_RUNTIME_STORAGE_KEY = 'zero_indexer_runtime_v1'
export const ZERO_INDEXER_REGISTRY_CACHE_KEY = 'zero_indexer_registry_cache_v1'

export function parseZeroIndexerEnabled(raw: unknown): boolean {
  const state = decodePersistedWalletSettings(raw)
  return state?.zeroIndexerEnabled !== false
}

function backgroundRecord(value: unknown): Record<string, unknown> | null {
  if (isRuntimeReply(value)) return runtimeReplyRecord(value)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

export async function readZeroIndexerOptionsForWorker(
  network: Network
): Promise<ZeroIndexerOptions | null> {
  const result = backgroundRecord(
    await request({
      type: 'network/privacy',
      action: 'options',
      network
    })
  )
  if (!result) {
    throw new Error('Invalid privacy broadcast configuration response')
  }
  if (result.success !== true) {
    throw new Error('Privacy broadcast configuration is unavailable')
  }
  return parseZeroIndexerRuntimeOptions(result.options)
}

export async function readZeroIndexerEnabled(): Promise<boolean> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseZeroIndexerEnabled(stored[SETTINGS_STORAGE_KEY])
}

export async function writeZeroIndexerEnabled(enabled: boolean): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, { zeroIndexerEnabled: enabled })
    })
  })
}
