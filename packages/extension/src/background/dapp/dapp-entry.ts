import { dappHandler } from './dapp-handler'
import type { DAppTabInfo } from './dapp-document'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { backgroundState } from '../bootstrap/runtime-state'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { credentialSession } from '../wallet/credential-session'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { needsUnlock } from '@/lib/lock-utils'
import { closeAllPopupWindows } from '../surface/window-manager'
import {
  isAssignedSidePanelPromptSender,
  openExtensionPrompt,
  readPromptSourceWindowId
} from '../surface/extension-prompt-surface'
import { UI_CONFIG } from '@/config/extension'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import {
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender,
  isRuntimeRecord
} from '@/lib/runtime-message-security'

/**
 * Ensures dappHandler is initialized and ready
 * Safe to call multiple times (idempotent)
 */
export async function ensureDAppHandlerReady(): Promise<void> {
  // Initialize if not already done (idempotent)
  await dappHandler.initialize()

  // If wallet is locked, clear permission cache and don't restore
  if (backgroundZcashWalletRuntime.isLocked()) {
    dappHandler.clearPermissions()
    return
  }

  // Restore permissions if not already done
  if (!backgroundZcashWalletRuntime.isLocked()) {
    await dappHandler.restorePermissionsFromStorage()
  }
}

export function restoreBackgroundZcashRuntimeFromSession(): Promise<boolean> {
  if (!backgroundZcashWalletRuntime.isLocked()) return Promise.resolve(true)
  if (backgroundState.backgroundSessionRestore) return backgroundState.backgroundSessionRestore
  backgroundState.backgroundSessionRestore = (async () => {
    await rehydrateWalletStore()
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!currentWalletId) return false
    const wallet = useWalletStore.getState().getWallet(currentWalletId)
    if (!wallet) return false
    if (
      !isZcashHardwareKeySource(wallet.keySource) &&
      !(await credentialSession.bindZcashCredential(currentWalletId))
    ) {
      return false
    }
    await backgroundZcashWalletRuntime.initialize()
    return backgroundZcashWalletRuntime.restoreFromCredentialSession(
      currentWalletId,
      currentAccountId || undefined
    )
  })().finally(() => {
    backgroundState.backgroundSessionRestore = null
  })
  return backgroundState.backgroundSessionRestore
}

export async function handleDAppRequest(
  request: any,
  origin: string,
  tabInfo: DAppTabInfo = {}
): Promise<any> {
  try {
    await ensureDAppHandlerReady()

    if (request.method === 'zcash_getAccounts') {
      // This silent read needs only an attested unlock session and persisted
      // public addresses. Avoid restoring WASM here: an existing wallet sync
      // may legitimately hold the core lock while the service worker restarts.
      if (
        backgroundZcashWalletRuntime.isLocked() &&
        !(await credentialSession.hasUnlockSession())
      ) {
        return null
      }
      return dappHandler.getSilentAccounts(origin, tabInfo)
    }

    // Silent methods never trigger unlock
    const silentMethods = [
      'zcash_getAccounts',
      'zcash_getBalance',
      'zcash_getMaxTransfer',
      'zcash_getAddresses',
      'zcash_getPublicKey'
    ]
    const isSilentMethod = silentMethods.includes(request.method)

    if (request.method === 'zcash_requestAccounts') {
      const hasWallet = useWalletStore.getState().wallets.length > 0

      if (!hasWallet && !(await credentialLifecycle.hasActiveWalletSet())) {
        return await dappHandler.handleRequest({
          method: request.method,
          params: request.params,
          origin,
          tabInfo
        })
      }
    }

    // Non-silent methods require unlock
    if (!isSilentMethod) {
      const unlockRequired = await needsUnlock({
        hasUnlockSession: () => credentialSession.hasUnlockSession()
      })

      if (unlockRequired) {
        await promptUnlock({
          restoreZcashRuntime: false,
          sourceWindowId: readPromptSourceWindowId(tabInfo)
        })
        // After unlock, continue to process the request (don't throw error)
      }
    }

    if (
      request.method === 'zcash_requestAccounts' &&
      useWalletStore.getState().wallets.length === 0
    ) {
      return dappHandler.handleRequest({
        method: request.method,
        params: request.params,
        origin,
        tabInfo
      })
    }

    // Process request
    return await dappHandler.handleRequest({
      method: request.method,
      params: request.params,
      origin,
      tabInfo
    })
  } catch (error: any) {
    console.warn('[Background] DApp request error:', error)
    throw error
  }
}

/**
 * Open unlock window and wait for unlock completion
 */
export async function promptUnlock(
  options: { readonly restoreZcashRuntime?: boolean; readonly sourceWindowId?: number } = {}
): Promise<void> {
  await closeAllPopupWindows()

  const session = await openExtensionPrompt({
    sourceWindowId: options.sourceWindowId,
    route: '/unlock?from=dapp',
    popupUrl: 'index.html#unlock?from=dapp',
    width: UI_CONFIG.DAPP_WINDOW.WIDTH,
    height: UI_CONFIG.DAPP_WINDOW.HEIGHT,
    failureMessage: 'Unlock window was created without an ID'
  })

  const unlockPromise = new Promise<void>((resolve, reject) => {
    let settled = false
    let unlockReceived = false
    let timeoutId: ReturnType<typeof setTimeout>
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      chrome.runtime.onMessage.removeListener(listener)
      if (error) reject(error)
      else resolve()
    }

    void session.dismissed.then(() => {
      if (!unlockReceived) {
        finish(new Eip1193ProviderError(4001, 'User cancelled the unlock request.'))
      }
    })

    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      const acceptsSender =
        session.surface === 'side-panel'
          ? isAssignedSidePanelPromptSender(sender, session)
          : isOwnExtensionRouteSender(sender, chrome.runtime.id, '/unlock', {
              windowId: session.windowId
            })
      if (
        !isRuntimeRecord(message) ||
        message.type !== 'UNLOCK_SUCCESS' ||
        !hasExactRuntimeKeys(message, ['type']) ||
        !acceptsSender
      ) {
        return
      }

      unlockReceived = true
      void (async () => {
        try {
          if (options.restoreZcashRuntime === false) {
            finish()
            return
          }
          if (!(await restoreBackgroundZcashRuntimeFromSession())) {
            console.warn('[Background] Failed to unlock the Zcash wallet runtime')
            finish(new Error('Background unlock failed'))
            return
          }
          finish()
        } catch (error) {
          console.warn('[Background] Error unlocking the Zcash wallet runtime:', error)
          finish(error)
        }
      })()
    }
    chrome.runtime.onMessage.addListener(listener)

    timeoutId = setTimeout(() => {
      finish(new Error('Unlock timeout'))
    }, 300000)
  })

  // Wait for unlock to complete
  await unlockPromise
}
