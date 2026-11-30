import { useEffect } from 'react'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '@/store/settings-store'
import { SWAP_PREFERENCES_STORAGE_KEY, useSwapPreferences } from '@/store/swap-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { watchZcashBalance } from '@/store/balance'

const WALLET_STORAGE_KEY = 'wallet_state'

function readWalletScope(): string | null {
  const { currentWalletId, currentAccountId } = useWalletStore.getState()
  return currentWalletId && currentAccountId ? `${currentWalletId}:${currentAccountId}` : null
}

/** Keeps long-lived extension pages aligned with persisted wallet state. */
export function usePersistedExtensionContextSync(): void {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)

  useEffect(() => {
    let queue: Promise<void> = Promise.resolve()

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') return
      const walletChanged = Object.prototype.hasOwnProperty.call(changes, WALLET_STORAGE_KEY)
      const settingsChanged = Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)
      const swapPreferencesChanged = Object.prototype.hasOwnProperty.call(
        changes,
        SWAP_PREFERENCES_STORAGE_KEY
      )
      if (!walletChanged && !settingsChanged && !swapPreferencesChanged) return

      queue = queue
        .catch(() => {})
        .then(async () => {
          const previousWalletScope = readWalletScope()
          if (walletChanged) await rehydrateWalletStore()
          if (settingsChanged) await useSettingsStore.persist.rehydrate()
          if (swapPreferencesChanged) await useSwapPreferences.persist.rehydrate()

          if (walletChanged && readWalletScope() !== previousWalletScope) {
            useTransactionResultStore.getState().clear()
          }
        })
        .catch(error => {
          console.error('[Popup] Failed to synchronize persisted wallet context:', error)
        })
    }

    chrome.storage.onChanged.addListener(handleStorageChanged)
    return () => chrome.storage.onChanged.removeListener(handleStorageChanged)
  }, [])

  useEffect(() => {
    if (walletId && accountId) return watchZcashBalance(network, walletId, accountId)
  }, [network, walletId, accountId])
}
