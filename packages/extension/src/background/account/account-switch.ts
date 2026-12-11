import { request } from '@/lib/runtime-request'
import { cancelNearAccessKeyWork } from '@/background/network/near/access-key-lifecycle'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { flushWalletStore, rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { matchesWalletAccount, type WalletAccountContext } from '@/core/wallet/account-scope'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { pendingRequestsManager } from '@/background/dapp/approvals/pending-requests'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { importPrivateKeyWallet } from '@/background/credentials/private-key-wallet'
import { syncScheduler, withSyncPriority } from '@/background/network/zcash/sync-scheduler'

export async function switchActiveAccountPersistently(walletId: string, accountId: string) {
  await rehydrateWalletStore()
  await backgroundZcashWalletRuntime.initialize()

  const target = Object.freeze({ walletId, accountId })
  let previous: WalletAccountContext | null = null
  return accountContextTransition.runAccountSwitch(target, {
    readCurrent: () => {
      const state = useWalletStore.getState()
      previous =
        state.currentWalletId && state.currentAccountId
          ? { walletId: state.currentWalletId, accountId: state.currentAccountId }
          : null
      return previous
    },
    validateTarget: () => {
      const wallet = useWalletStore.getState().getWallet(walletId)
      if (!wallet) throw new Error('Wallet not found')
      if (!wallet.accounts.some(account => account.id === accountId)) {
        throw new Error('Account not found')
      }
    },
    commit: async () => {
      await backgroundZcashWalletRuntime.switchAccountAuthoritatively(walletId, accountId)
      try {
        return await credentialLifecycle.selectActiveAccount(walletId, accountId)
      } catch (error) {
        if (previous && !matchesWalletAccount(previous, target)) {
          try {
            await backgroundZcashWalletRuntime.switchAccountAuthoritatively(
              previous.walletId,
              previous.accountId
            )
          } catch {
            throw new Error('Active Account selection failed and the V1 pointer rollback failed')
          }
        }
        throw error
      }
    }
  })
}

interface AccountSwitchHandlersOptions {
  readonly isLockCleanupPending: () => boolean
  readonly captureAccountSwitchCompletion: (walletId: string, accountId: string) => () => void
  readonly handleAccountSwitched: () => Promise<void>
  readonly notifyNativeActiveAccount: () => readonly (Promise<unknown> | undefined)[]
}

export function createAccountSwitchHandlers({
  isLockCleanupPending,
  captureAccountSwitchCompletion,
  handleAccountSwitched,
  notifyNativeActiveAccount
}: AccountSwitchHandlersOptions) {
  function handleAccountSwitchedMessage(walletId?: string, accountId?: string): Promise<void> {
    cancelNearAccessKeyWork()
    if (walletId && accountId) {
      pendingRequestsManager.cancelExceptContext(walletId, accountId)
    } else {
      pendingRequestsManager.cancelAll()
    }
    return Promise.resolve().then(async () => {
      if (!walletId || !accountId) return handleAccountSwitched()
      await accountContextTransition.invalidateExcept({ walletId, accountId })
      await switchActiveAccountPersistently(walletId, accountId)
      const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
      if (!backgroundZcashWalletRuntime.isLocked()) {
        await backgroundZcashWalletRuntime.ensureWalletCoreAccount(walletId, accountId)
      }
      assertCurrent()
      syncScheduler.onAccountSwitched(walletId)
      await handleAccountSwitched()
      assertCurrent()
    })
  }

  async function finishReimportedAccountSwitch(walletId: string, accountId: string): Promise<void> {
    cancelNearAccessKeyWork()
    const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
    await accountContextTransition.invalidateExcept({ walletId, accountId })
    assertCurrent()
    pendingRequestsManager.cancelExceptContext(walletId, accountId)
    syncScheduler.onAccountSwitched(walletId)
    await handleAccountSwitched()
    assertCurrent()
  }

  async function handleSwitchWalletAccount(walletId: string, accountId: string) {
    return withSyncPriority(async () => {
      await rehydrateWalletStore()
      const sameWallet = useWalletStore.getState().currentWalletId === walletId
      syncScheduler.abortSync(sameWallet ? walletId : undefined)
      const syncIdle = sameWallet
        ? await syncScheduler.waitForWalletSyncIdle(walletId, 30_000)
        : await syncScheduler.waitForActiveSyncIdle(30_000)
      if (!syncIdle) throw new Error('Wallet sync did not stop before account switch')

      await rehydrateWalletStore()
      await backgroundZcashWalletRuntime.initialize()
      if (!(await credentialSession.hasUnlockSession()) || isLockCleanupPending()) {
        if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
        throw new Error('Wallet is locked. Please unlock and try again.')
      }

      const wallet = useWalletStore.getState().getWallet(walletId)
      if (!wallet) {
        return accountContextTransition.runActiveOperation(async () => {
          cancelNearAccessKeyWork()
          const selection = await credentialLifecycle.selectActiveAccount(walletId, accountId)
          if (selection.status === 'storage-v2-inactive') throw new Error('Wallet not found')
          await synchronizeNativeActiveAccount(walletId, accountId)
          return { selectionStatus: selection.status, generationId: selection.generationId }
        })
      }
      const restoreFromSession = backgroundZcashWalletRuntime.getSessionPassword() === null
      // Restore the selected credential without requiring a Zcash binding for
      // the previous account. Hardware credentials have no software capsule.
      if (
        restoreFromSession &&
        !isZcashHardwareKeySource(wallet.keySource) &&
        !(await credentialSession.bindZcashCredential(walletId))
      ) {
        await backgroundZcashWalletRuntime.lock().catch(() => {})
        throw new Error('Wallet credential is not available in the active session')
      }
      const selection = await switchActiveAccountPersistently(walletId, accountId)
      const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
      pendingRequestsManager.cancelExceptContext(walletId, accountId)
      if (restoreFromSession) {
        if (
          !(await backgroundZcashWalletRuntime.restoreFromCredentialSession(walletId, accountId))
        ) {
          throw new Error('Wallet credential session could not restore the selected account')
        }
      } else {
        await backgroundZcashWalletRuntime.ensureWalletCoreAccount(walletId, accountId)
      }
      assertCurrent()
      syncScheduler.onAccountSwitched(walletId)
      await handleAccountSwitched()
      assertCurrent()
      return { selectionStatus: selection.status, generationId: selection.generationId }
    })
  }

  async function synchronizeNativeActiveAccount(
    walletId: string,
    accountId: string
  ): Promise<void> {
    useWalletStore.getState().clearCurrentAccount()
    backgroundZcashWalletRuntime.synchronizeActiveWalletFromStore()
    await flushWalletStore()
    syncScheduler.onZcashAccountUnavailable()
    pendingRequestsManager.cancelExceptContext(walletId, accountId)
    await Promise.allSettled(notifyNativeActiveAccount())
    await request({ type: 'account/context-changed' }).catch(() => {})
  }

  async function handleImportPrivateKeyWallet(input: Parameters<typeof importPrivateKeyWallet>[0]) {
    syncScheduler.pauseForTx()
    try {
      syncScheduler.abortSync()
      const result = await importPrivateKeyWallet(input)
      await synchronizeNativeActiveAccount(result.keyDomainId, result.accountId)
      return result
    } finally {
      syncScheduler.resumeAfterTx()
    }
  }

  return {
    finishReimportedAccountSwitch,
    handleAccountSwitchedMessage,
    handleImportPrivateKeyWallet,
    handleSwitchWalletAccount
  }
}
