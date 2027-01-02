import { WALLET_CONFIG, type TaskPauseAfterMs } from '@/config/wallet'
import {
  parseChainEndpointSettings,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'

export const SETTINGS_STORAGE_KEY = 'wallet_settings'
const SETTINGS_LOCK_NAME = 'noir-wallet-settings'

export async function withWalletSettingsLock<T>(operation: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Wallet settings coordination is unavailable')
  return navigator.locks.request(SETTINGS_LOCK_NAME, operation)
}

export type PersistedWalletSettings = Record<string, unknown>

/**
 * Applies `patch` to the settings as stored right now, under the shared lock. Writing back a
 * snapshot read earlier would undo what another extension context saved in between.
 */
export async function patchStoredWalletSettings(patch: PersistedWalletSettings): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(stored[SETTINGS_STORAGE_KEY], patch)
    })
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Decodes the Zustand persist envelope stored by every extension context.
 * Direct state objects are accepted only for compatibility with pre-envelope
 * values; new writes continue to use `{ state, version }`.
 */
export function decodePersistedWalletSettings(raw: unknown): PersistedWalletSettings | null {
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
  }

  if (!isRecord(parsed)) return null
  if (!('state' in parsed)) return parsed
  return isRecord(parsed.state) ? parsed.state : null
}

export async function removeLegacyNymPreferences(): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!isRecord(parsed)) return
    const state = decodePersistedWalletSettings(parsed)
    if (!state || !('nymPrivateBroadcastEnabled' in state || 'nymRoutedGroups' in state)) return
    delete state.nymPrivateBroadcastEnabled
    delete state.nymRoutedGroups
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: typeof raw === 'string' ? JSON.stringify(parsed) : parsed
    })
  })
}

export function resolvePersistedAutoLockMs(
  raw: unknown,
  defaultMs: number,
  allowedMs: readonly number[]
): number {
  const value = decodePersistedWalletSettings(raw)?.autoLockMs
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultMs
  return value === 0 || allowedMs.includes(value) ? value : defaultMs
}

/** How late a task step may run before the task pauses: one of the choices, else the default. */
export function resolvePersistedTaskPauseAfterMs(raw: unknown): TaskPauseAfterMs {
  const value = decodePersistedWalletSettings(raw)?.taskPauseAfterMs
  return (
    WALLET_CONFIG.TASK_PAUSE_AFTER.OPTIONS.find(option => option.value === value)?.value ??
    WALLET_CONFIG.TASK_PAUSE_AFTER.DEFAULT_MS
  )
}

export type PersistedNetworkMode = 'mainnet' | 'testnet'

export function resolvePersistedNetworkChainEndpointSettings(
  raw: unknown,
  network: PersistedNetworkMode
): unknown {
  const state = decodePersistedWalletSettings(raw)
  const byNetwork = state?.chainEndpointSettingsByNetwork
  if (isRecord(byNetwork)) return byNetwork[network]
  return state?.chainEndpointSettings
}

export function decodePersistedChainEndpointSettings(
  raw: unknown,
  network: PersistedNetworkMode
): ChainEndpointSettings {
  return parseChainEndpointSettings(resolvePersistedNetworkChainEndpointSettings(raw, network))
}

export function resolvePersistedNetworkMode(
  raw: unknown,
  fallback: PersistedNetworkMode
): PersistedNetworkMode {
  const state = decodePersistedWalletSettings(raw)
  if (raw !== undefined && state === null) {
    throw new Error('Persisted wallet settings are corrupted')
  }
  if (!state || state.networkMode === undefined) return fallback
  if (state.networkMode !== 'mainnet' && state.networkMode !== 'testnet') {
    throw new Error('Persisted wallet network mode is invalid')
  }
  return state.networkMode
}

export function updatePersistedWalletSettings(
  raw: unknown,
  patch: PersistedWalletSettings
): string | PersistedWalletSettings {
  const preserveSerializedRepresentation = typeof raw === 'string'
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error('Persisted wallet settings are corrupted')
    }
  }

  if (parsed === undefined || parsed === null) {
    return { state: { ...patch }, version: 0 }
  }
  if (!isRecord(parsed)) throw new Error('Persisted wallet settings are corrupted')
  let updated: PersistedWalletSettings
  if (!Object.prototype.hasOwnProperty.call(parsed, 'state')) {
    updated = { ...parsed, ...patch }
  } else {
    if (!isRecord(parsed.state)) throw new Error('Persisted wallet settings are corrupted')
    updated = { ...parsed, state: { ...parsed.state, ...patch } }
  }
  return preserveSerializedRepresentation ? JSON.stringify(updated) : updated
}
