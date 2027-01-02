import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import {
  importedAccountFlags,
  importedAccountPreferenceKeys,
  parseImportedAccountPreferences
} from '@/core/wallet/imported-account-preferences'
import {
  SETTINGS_STORAGE_KEY,
  decodePersistedWalletSettings,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/infrastructure/persistence/wallet-settings-storage'

export async function readImportedAccountPreferenceFlags(walletId: string, accountId: string) {
  return withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const state = decodePersistedWalletSettings(stored[SETTINGS_STORAGE_KEY])
    return importedAccountFlags(
      DEFAULT_NETWORK,
      walletId,
      accountId,
      parseImportedAccountPreferences(state?.importedAccountPreferences)
    )
  })
}

export async function clearAllImportedAccountPreferences(): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    const state = decodePersistedWalletSettings(raw)
    if (raw !== undefined && state === null) {
      throw new Error('Persisted wallet settings are corrupted')
    }
    const current = parseImportedAccountPreferences(state?.importedAccountPreferences)
    if (Object.keys(current).length === 0) return
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, {
        importedAccountPreferences: {}
      })
    })
  })
}

export async function clearImportedAccountPreferences(
  walletId: string,
  accountIds: readonly string[]
): Promise<void> {
  if (accountIds.length === 0) return
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    const state = decodePersistedWalletSettings(raw)
    if (raw !== undefined && state === null) {
      throw new Error('Persisted wallet settings are corrupted')
    }
    const current = parseImportedAccountPreferences(state?.importedAccountPreferences)
    const next = { ...current }
    let changed = false
    for (const accountId of accountIds) {
      const keys = importedAccountPreferenceKeys(DEFAULT_NETWORK, walletId, accountId)
      for (const key of Object.values(keys)) {
        if (key in next) {
          delete next[key]
          changed = true
        }
      }
    }
    if (!changed) return
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, {
        importedAccountPreferences: next
      })
    })
  })
}
