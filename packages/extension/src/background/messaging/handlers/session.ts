import { backgroundServices } from '../../bootstrap/services'
import {
  handleWalletLock,
  handleWalletUnlock,
  performKeyringRuntimesResetAfterCredentialChange
} from '../../wallet/session-transitions'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { credentialSession } from '../../wallet/credential-session'
import { accountContextTransition } from '../../account/account-context-transition'
import { rehydrateWalletStore } from '@/store/wallet-store'
import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleWalletUnlockMessage: RuntimeHandler = (message, _sender, sendResponse) => {
  const debugTimings: Record<string, number> = {}
  let previous = __DEBUG_LOGS__ ? performance.now() : 0
  const mark = (stage: string) => {
    const now = performance.now()
    debugTimings[stage] = Math.round(now - previous)
    previous = now
  }
  const reply = (result: Record<string, unknown>) => {
    if (__DEBUG_LOGS__) {
      mark('finish')
      sendResponse({ ...result, debugTimings })
    } else sendResponse(result)
  }
  handleWalletUnlock(message.password as string, __DEBUG_LOGS__ ? mark : undefined)
    .then(reply)
    .catch(error => {
      reply({ error: error.message })
    })
  return true
}

const handleCheckWalletAutoLock: RuntimeHandler = (_message, _sender, sendResponse) => {
  backgroundServices.backgroundAutoLock
    .reconcile()
    .then(() => credentialSession.hasUnlockSession())
    .then(active => sendResponse({ active }))
    .catch(() => sendResponse({ error: 'Unable to check wallet auto-lock' }))
  return true
}

const handleGetWalletSessionState: RuntimeHandler = (_message, _sender, sendResponse) => {
  credentialSession
    .hasUnlockSession()
    .then(active => {
      sendResponse({ active })
      if (!active) {
        void backgroundServices.backgroundAutoLock.reconcile().catch(error => {
          console.warn('[Background] Auto-lock reconciliation failed:', error)
        })
      }
    })
    .catch(() => sendResponse({ active: false }))
  return true
}

const handleChangeWalletPassword: RuntimeHandler = (message, _sender, sendResponse) => {
  let credentialsChanged = false
  accountContextTransition
    .runActiveOperation(async () => {
      await rehydrateWalletStore()
      await credentialLifecycle.changePassword(
        message.currentPassword as string,
        message.newPassword as string
      )
      credentialsChanged = true
      await performKeyringRuntimesResetAfterCredentialChange()
    })
    .then(() => {
      sendResponse({ success: true })
    })
    .catch(async error => {
      const requiresLock =
        credentialsChanged ||
        (await credentialLifecycle.passwordChangeFailureRequiresLock().catch(() => true))
      if (requiresLock && !credentialsChanged) {
        await accountContextTransition
          .runActiveOperation(performKeyringRuntimesResetAfterCredentialChange)
          .catch(() => {})
      }
      sendResponse({
        error: error instanceof Error ? error.message : 'Password change failed',
        requiresLock
      })
    })
  return true
}

const handleWalletLocked: RuntimeHandler = (_message, _sender, sendResponse) => {
  handleWalletLock()
    .then(() => sendResponse({ success: true }))
    .catch(error => sendResponse({ error: error.message }))
  return true
}

export const sessionHandlers: RuntimeHandlerMap = {
  WALLET_UNLOCK: handleWalletUnlockMessage,
  CHECK_WALLET_AUTO_LOCK: handleCheckWalletAutoLock,
  GET_WALLET_SESSION_STATE: handleGetWalletSessionState,
  CHANGE_WALLET_PASSWORD: handleChangeWalletPassword,
  WALLET_LOCKED: handleWalletLocked
}
