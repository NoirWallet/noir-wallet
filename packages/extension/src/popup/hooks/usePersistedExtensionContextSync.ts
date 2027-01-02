import { useEffect } from 'react'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '@/store/settings-store'
import { SWAP_PREFERENCES_STORAGE_KEY, useSwapPreferences } from '@/store/swap-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { buildAccountKey, useAccountDataStore } from '@/store/account-data-store'
import {
  ADDRESS_BOOK_STORAGE_KEY,
  initializeAddressBook,
  refreshAddressBook
} from '@/store/address-book-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { isTransactionStatusUpdatedMessage } from '@/types/transaction-messages'
import { getOwnExtensionSenderContext, isRuntimeRecord } from '@/lib/runtime-message-security'
import { watchZcashBalance, watchZcashSyncProgress } from '@/store/balance'
import { useIncognitoSetupStore } from '@/store/incognito-setup-store'
import { DAPP_EXECUTION_MODE_STORAGE_KEY } from '@/core/dapp/dapp-execution-mode'
import { didCredentialSessionEnd } from '@/core/wallet/credential-session-state'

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
  const reloadTransactions = useAccountDataStore(state => state.reloadTransactions)

  useEffect(() => {
    void initializeAddressBook().catch(() => {})
  }, [])

  useEffect(() => {
    const handleMessage = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (
        !isRuntimeRecord(message) ||
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker'
      )
        return
      if (message.type === 'ACCOUNT_CONTEXT_CHANGED') {
        void rehydrateWalletStore().catch(error => {
          console.error('[Popup] Failed to refresh the active Account context:', error)
        })
        return
      }
      if (
        message.type === 'TRANSACTION_ADDED' ||
        message.type === 'TRANSACTION_UPDATED' ||
        isTransactionStatusUpdatedMessage(message)
      ) {
        if (typeof message.accountKey !== 'string' || !message.accountKey) return
        reloadTransactions(message.accountKey).catch(console.error)
      }
    }

    chrome.runtime.onMessage.addListener(handleMessage)
    const { currentAccountId, currentWalletId, currentNetwork } = useWalletStore.getState()
    if (currentAccountId && currentWalletId) {
      const accountKey = buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
      reloadTransactions(accountKey).catch(console.error)
    }
    return () => chrome.runtime.onMessage.removeListener(handleMessage)
  }, [reloadTransactions])

  useEffect(() => {
    let queue: Promise<void> = Promise.resolve()

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (didCredentialSessionEnd(changes, areaName)) useIncognitoSetupStore.getState().clear()
      if (areaName !== 'local') return
      if (DAPP_EXECUTION_MODE_STORAGE_KEY in changes) useIncognitoSetupStore.getState().refresh()
      const walletChanged = Object.prototype.hasOwnProperty.call(changes, WALLET_STORAGE_KEY)
      const settingsChanged = Object.prototype.hasOwnProperty.call(changes, SETTINGS_STORAGE_KEY)
      const swapPreferencesChanged = Object.prototype.hasOwnProperty.call(
        changes,
        SWAP_PREFERENCES_STORAGE_KEY
      )
      const addressBookChanged = Object.prototype.hasOwnProperty.call(
        changes,
        ADDRESS_BOOK_STORAGE_KEY
      )
      if (!walletChanged && !settingsChanged && !swapPreferencesChanged && !addressBookChanged)
        return

      queue = queue
        .catch(() => {})
        .then(async () => {
          const previousWalletScope = readWalletScope()
          if (walletChanged) await rehydrateWalletStore()
          if (settingsChanged) await useSettingsStore.persist.rehydrate()
          if (swapPreferencesChanged) await useSwapPreferences.persist.rehydrate()
          if (addressBookChanged) await refreshAddressBook()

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

  useEffect(() => watchZcashSyncProgress(), [])

  useEffect(() => {
    if (walletId && accountId) return watchZcashBalance(network, walletId, accountId)
  }, [network, walletId, accountId])
}
