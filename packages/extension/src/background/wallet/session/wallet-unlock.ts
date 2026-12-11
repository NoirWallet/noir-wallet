import { UI_CONFIG } from '@/config/extension'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isNativeHardwareWalletId } from '@/core/wallet/native-hardware-identity'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { resolveWalletUnlockPath } from '@/core/wallet/wallet-unlock-path'
import { CredentialAuthenticationError } from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender,
  isRuntimeRecord
} from '@/lib/runtime-message-security'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { closeAllPopupWindows } from '../../platform/window-manager'
import { accountContextTransition } from '../../account/account-context-transition'
import { credentialLifecycle } from '../../credentials/credential-lifecycle'
import { credentialSession } from './credential-session'
import type { WalletSessionLifecycle } from './session-lifecycle'
import { backgroundZcashWalletRuntime } from '../../network/zcash/zcash-wallet-runtime'

export type WalletUnlockResult = Awaited<ReturnType<typeof backgroundZcashWalletRuntime.unlock>> & {
  readonly credentialStatus?: string
  readonly nativeV2Only?: true
  readonly needsWalletImport?: true
  readonly error?: string
}

interface WalletUnlockOptions {
  readonly restoreRuntimeFromSession: WalletSessionLifecycle['restoreRuntimeFromSession']
  readonly lockRuntimeState: WalletSessionLifecycle['lockRuntimeState']
  readonly synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
  readonly notifyNativeV2AccountsChanged: () => readonly (Promise<unknown> | undefined)[]
  readonly notifyRestoredZcashAccounts: () => Promise<void>
}

export async function loadWalletSessionRestoreTarget() {
  await rehydrateWalletStore()
  const { currentWalletId, currentAccountId, getWallet } = useWalletStore.getState()
  const wallet = currentWalletId ? getWallet(currentWalletId) : null
  if (!currentWalletId || !wallet) return null
  return {
    walletId: currentWalletId,
    accountId: currentAccountId || undefined,
    isHardware: isZcashHardwareKeySource(wallet.keySource)
  }
}

export function createWalletUnlockHandlers({
  restoreRuntimeFromSession,
  lockRuntimeState,
  synchronizeCurrentSoftwareWalletNetworkMetadata,
  notifyNativeV2AccountsChanged,
  notifyRestoredZcashAccounts
}: WalletUnlockOptions) {
  /**
   * Open unlock window and wait for unlock completion
   */
  async function promptUnlock(
    options: { readonly restoreZcashRuntime?: boolean } = {}
  ): Promise<void> {
    await closeAllPopupWindows()

    const lastWindow = await chrome.windows.getLastFocused()
    const windowWidth = UI_CONFIG.DAPP_WINDOW.WIDTH
    const windowHeight = UI_CONFIG.DAPP_WINDOW.HEIGHT

    const left =
      lastWindow?.left !== undefined && lastWindow?.width !== undefined
        ? lastWindow.left + lastWindow.width - windowWidth - 20
        : undefined
    const top = lastWindow?.top !== undefined ? lastWindow.top + 100 : undefined

    const unlockWindow = await chrome.windows.create({
      url: 'index.html#unlock?from=dapp',
      type: 'popup',
      width: windowWidth,
      height: windowHeight,
      left: left,
      top: top,
      focused: true
    })
    if (typeof unlockWindow.id !== 'number') {
      throw new Error('Unlock window was created without an ID')
    }
    const unlockWindowId = unlockWindow.id

    const unlockPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      let unlockReceived = false
      let timeoutId: ReturnType<typeof setTimeout>
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutId)
        chrome.runtime.onMessage.removeListener(listener)
        chrome.windows.onRemoved.removeListener(onWindowRemoved)
        if (error) reject(error)
        else resolve()
      }

      const onWindowRemoved = (removedId: number) => {
        if (removedId === unlockWindowId && !unlockReceived) {
          finish(new Eip1193ProviderError(4001, 'User cancelled the unlock request.'))
        }
      }

      const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
        if (
          !isRuntimeRecord(message) ||
          message.type !== 'wallet/unlock-success' ||
          !hasExactRuntimeKeys(message, ['type']) ||
          !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/unlock', {
            windowId: unlockWindowId
          })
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
            if (!(await restoreRuntimeFromSession())) {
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
      chrome.windows.onRemoved.addListener(onWindowRemoved)

      timeoutId = setTimeout(() => {
        finish(new Error('Unlock timeout'))
      }, 300000)
    })

    // Wait for unlock to complete
    await unlockPromise
  }

  function restoreZcashDAppPermissionsAfterUnlock(): void {
    void backgroundZcashWalletRuntime
      .waitForAccountReady(15000)
      .then(() =>
        accountContextTransition.runActiveOperation(async () => {
          if (
            backgroundZcashWalletRuntime.isLocked() ||
            !(await credentialSession.hasUnlockSession())
          )
            return

          await notifyRestoredZcashAccounts()
        })
      )
      .catch(err => {
        console.warn('[Background] dApp permission restore deferred:', err)
      })
  }

  async function performWalletUnlock(password: string): Promise<WalletUnlockResult> {
    try {
      await rehydrateWalletStore()
      await backgroundZcashWalletRuntime.initialize()
      await backgroundZcashWalletRuntime.lock()

      const walletState = useWalletStore.getState()
      const hasRetainedV1Wallet = walletState.wallets.some(
        wallet => wallet.id === walletState.currentWalletId || wallet.accounts.length > 0
      )
      const storageV2SupportsZcash = await credentialLifecycle.activeAccountSupportsChain('zcash')
      const unlockPath = resolveWalletUnlockPath(
        await credentialLifecycle.getActiveWalletSetMode(),
        storageV2SupportsZcash,
        hasRetainedV1Wallet
      )
      if (unlockPath.kind === 'native-v2') {
        const attemptStatus = await SecureStorage.getLoginAttempts()
        if (attemptStatus.isLocked) {
          return {
            success: false,
            isLocked: true,
            remainingAttempts: 0,
            lockRemainingMs: attemptStatus.lockRemainingMs
          }
        }
        try {
          if (unlockPath.restoreZcashRuntime) {
            const restored = await backgroundZcashWalletRuntime.unlock(password, {
              allowMissingCredentialRecovery: true
            })
            if (!restored.success) return restored
          }
          const descriptor = await credentialSession.unlock(password, Date.now())
          if (!descriptor) throw new Error('No active Wallet credential was found')
          await Promise.all([
            SecureStorage.resetLoginAttempts(),
            SecureStorage.saveLastActivityTime()
          ])
          await Promise.allSettled(notifyNativeV2AccountsChanged())
          if (unlockPath.restoreZcashRuntime) restoreZcashDAppPermissionsAfterUnlock()
          return { success: true, credentialStatus: 'already-migrated', nativeV2Only: true }
        } catch (error) {
          console.warn(
            '[Background] Native V2 unlock failed:',
            error instanceof Error ? error.message : 'unknown error'
          )
          await lockRuntimeState().catch(() => {})
          if (!(error instanceof CredentialAuthenticationError)) {
            return {
              success: false,
              failure: 'operation_failed',
              error: 'Unable to unlock wallet. Please try again.'
            }
          }
          const failed = await SecureStorage.recordFailedAttempt()
          return {
            success: false,
            failure: 'wrong_password',
            isLocked: failed.isLocked,
            remainingAttempts: failed.remainingAttempts,
            lockRemainingMs: failed.lockRemainingMs
          }
        }
      }

      let result = await backgroundZcashWalletRuntime.unlock(password, {
        allowMissingCredentialRecovery: true
      })
      const previousWalletId = useWalletStore.getState().currentWalletId
      const previousWallet = previousWalletId
        ? useWalletStore.getState().getWallet(previousWalletId)
        : undefined
      const canRecoverIncompatibleHardware =
        result.failure === 'credential_invalid' &&
        previousWallet !== undefined &&
        previousWallet !== null &&
        isZcashHardwareKeySource(previousWallet.keySource) &&
        !isNativeHardwareWalletId(previousWallet.id)
      if (!result.success && !canRecoverIncompatibleHardware) {
        return result
      }

      // Without an active V2 pointer, the verified retained credential must migrate first.
      const credentials =
        result.recoveredWalletId && storageV2SupportsZcash !== null
          ? await credentialLifecycle.resumeActiveRetainedWalletForRecovery(
              password,
              result.recoveredWalletId
            )
          : await credentialLifecycle.synchronizeRetainedV1(password)
      if (!result.success && !credentials.detachedHardwareWallet) return result
      if (credentials.detachedHardwareWallet) {
        await rehydrateWalletStore()
        if (credentials.status === 'no-compatible-wallets') {
          await lockRuntimeState()
          return { success: false, needsWalletImport: true }
        }
        if (useWalletStore.getState().currentWalletId !== previousWalletId) {
          await backgroundZcashWalletRuntime.lock()
          if (useWalletStore.getState().currentWalletId) {
            result = await backgroundZcashWalletRuntime.unlock(password)
            if (!result.success) return result
          }
        }
      }
      if (result.recoveredWalletId && result.recoveredAccountId) {
        const selection = await credentialLifecycle.selectActiveAccount(
          result.recoveredWalletId,
          result.recoveredAccountId
        )
        if (selection.status === 'storage-v2-inactive') {
          throw new Error('Recovered wallet storage is unavailable')
        }
      }
      const lastUserActivityAt = Date.now()
      await credentialSession.unlock(password, lastUserActivityAt)
      const currentWalletId = useWalletStore.getState().currentWalletId
      const currentWallet = currentWalletId
        ? useWalletStore.getState().getWallet(currentWalletId)
        : null
      if (
        currentWalletId &&
        !isZcashHardwareKeySource(currentWallet?.keySource) &&
        !(await credentialSession.bindZcashCredential(currentWalletId))
      ) {
        await lockRuntimeState()
        throw new Error('Unable to bind the Zcash credential session')
      }
      await synchronizeCurrentSoftwareWalletNetworkMetadata()

      restoreZcashDAppPermissionsAfterUnlock()

      await SecureStorage.saveLastActivityTime()

      return { success: true, credentialStatus: credentials.status }
    } catch (error) {
      console.warn('Unlock error:', error)
      await lockRuntimeState().catch(() => {})
      throw error
    }
  }

  return { promptUnlock, performWalletUnlock }
}
