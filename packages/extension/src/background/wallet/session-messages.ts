import { credentialSession } from './credentials/credential-session'
import type { MessageHandlers } from '../message-dispatch'
import type { AutoLockCoordinator } from './auto-lock'
import type { WalletSessionLifecycle } from './session-lifecycle'

export function createWalletSessionHandlers({
  backgroundAutoLock,
  silentInitializeWasm,
  walletSessionLifecycle
}: {
  backgroundAutoLock: Pick<AutoLockCoordinator, 'reconcile'>
  silentInitializeWasm: () => Promise<void>
  walletSessionLifecycle: Pick<WalletSessionLifecycle, 'lock' | 'unlockWallet'>
}) {
  return {
    WALLET_UNLOCK(message, _sender, sendResponse) {
      walletSessionLifecycle
        .unlockWallet(message.password)
        .then(sendResponse)
        .catch(error => {
          sendResponse({ error: error.message })
        })
      return true
    },
    CHECK_WALLET_AUTO_LOCK(_message, _sender, sendResponse) {
      backgroundAutoLock
        .reconcile()
        .then(() => credentialSession.hasUnlockSession())
        .then(active => sendResponse({ active }))
        .catch(() => sendResponse({ error: 'Unable to check wallet auto-lock' }))
      return true
    },
    GET_WALLET_SESSION_STATE(_message, _sender, sendResponse) {
      credentialSession
        .hasUnlockSession()
        .then(active => {
          sendResponse({ active })
          if (!active) {
            void backgroundAutoLock.reconcile().catch(error => {
              console.warn('[Background] Auto-lock reconciliation failed:', error)
            })
          }
        })
        .catch(() => sendResponse({ active: false }))
      return true
    },
    GET_BACKGROUND_INITIALIZATION_STATE(_message, _sender, sendResponse) {
      silentInitializeWasm()
        .then(() => sendResponse({ ready: true }))
        .catch(() => sendResponse({ ready: false }))
      return true
    },
    WALLET_LOCKED(_message, _sender, sendResponse) {
      walletSessionLifecycle
        .lock()
        .then(() => sendResponse({ success: true }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    }
  } satisfies MessageHandlers
}
