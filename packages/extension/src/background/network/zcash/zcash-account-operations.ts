import { nearMnemonicWordCount } from '@/core/chains/near/mnemonic-create'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { logger } from '@/lib/logger'
import { prepareAddedNearAccount } from '../near/near-mnemonic-create'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { inspectZcashTransparentAccountHistory } from '@/core/wallet/zcash-account-history'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/lib/runtime-network'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '../../account/account-context-transition'
import { credentialLifecycle } from '../../credentials/credential-lifecycle'
import { credentialSession } from '../../wallet/session/credential-session'
import type { WalletSessionLifecycle } from '../../wallet/session/session-lifecycle'
import { syncScheduler, withTxSyncPause } from './sync-scheduler'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

export async function assertActiveBackgroundAccountScope(
  walletId: string,
  accountId: string,
  accountKey?: string
): Promise<void> {
  await credentialLifecycle.assertActiveAccountSupportsChain(walletId, accountId, 'zcash')
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
    throw new Error('Active account changed. Review this action again.')
  }
  if (
    accountKey !== undefined &&
    accountKey !== buildAccountKey(state.currentNetwork, walletId, accountId)
  ) {
    throw new Error('Transaction account scope does not match the active account')
  }
}

interface ZcashAccountOperationsOptions {
  readonly restoreRuntimeFromSession: WalletSessionLifecycle['restoreRuntimeFromSession']
  readonly synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
  readonly isRecoveryUnavailable: () => boolean
}

export function createZcashAccountOperations({
  restoreRuntimeFromSession,
  synchronizeCurrentSoftwareWalletNetworkMetadata,
  isRecoveryUnavailable
}: ZcashAccountOperationsOptions) {
  let zcashRecoveryScopeVersion = 0
  const invalidateRecoveryScope = () => {
    zcashRecoveryScopeVersion++
  }
  useWalletStore.subscribe((state, previous) => {
    if (
      state.currentNetwork !== previous.currentNetwork ||
      state.currentWalletId !== previous.currentWalletId ||
      state.currentAccountId !== previous.currentAccountId
    )
      invalidateRecoveryScope()
  })

  function createZcashRecoveryScope(walletId: string, accountId: string) {
    const network = backgroundZcashWalletRuntime.getNetwork()
    const scopeVersion = zcashRecoveryScopeVersion
    const accountKey = buildAccountKey(network, walletId, accountId)
    const isCurrent = () => {
      const state = useWalletStore.getState()
      return (
        !isRecoveryUnavailable() &&
        zcashRecoveryScopeVersion === scopeVersion &&
        state.currentNetwork === network &&
        state.currentWalletId === walletId &&
        state.currentAccountId === accountId
      )
    }
    return {
      isCurrent,
      assertCurrent: async () => {
        await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
        if (!(await credentialSession.hasUnlockSession()) || !isCurrent()) {
          throw new Error('Unlock this wallet to recover Zcash.')
        }
      }
    }
  }

  function captureAccountSwitchCompletion(walletId: string, accountId: string): () => void {
    const { isCurrent } = createZcashRecoveryScope(walletId, accountId)
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error('Account switch was superseded. Please try again.')
    }
    assertCurrent()
    return assertCurrent
  }

  function withZcashAccountOperation<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
    return accountContextTransition.runActiveOperationWhenReady(
      whenReady => withTxSyncPause(walletId, whenReady),
      operation
    )
  }

  async function withSelectedZcashAccountOperation<T>(
    expectedWalletId: string | undefined,
    operation: (walletId: string, accountId: string) => Promise<T>
  ): Promise<T> {
    await rehydrateWalletStore()
    const { currentWalletId, currentAccountId, currentNetwork } = useWalletStore.getState()
    if (
      !currentWalletId ||
      !currentAccountId ||
      (expectedWalletId && expectedWalletId !== currentWalletId)
    ) {
      throw new Error('Active account changed. Review this action again.')
    }
    const accountKey = buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
    return withZcashAccountOperation(currentWalletId, async () => {
      await assertActiveBackgroundAccountScope(currentWalletId, currentAccountId, accountKey)
      return operation(currentWalletId, currentAccountId)
    })
  }

  async function ensureZcashAccountProvisioningSession(): Promise<void> {
    await rehydrateWalletStore()
    await backgroundZcashWalletRuntime.initialize()
    if (!(await credentialSession.hasUnlockSession())) {
      if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
      throw new Error('Wallet is locked. Please unlock and try again.')
    }
    if (backgroundZcashWalletRuntime.isLocked() && !(await restoreRuntimeFromSession())) {
      throw new Error('Wallet is locked. Please unlock and try again.')
    }
    if (backgroundZcashWalletRuntime.getSessionPassword() === null) {
      const password = await credentialSession.getProvisioningPassword()
      const unlocked = await backgroundZcashWalletRuntime.unlock(password, { skipFailCount: true })
      if (!unlocked.success) {
        throw new Error('Wallet credential session could not authorize account setup')
      }
    }
  }

  async function prepareNextZcashSoftwareAccount(walletId: string): Promise<{
    derivationIndex: number
    transparentAddress: string
  }> {
    syncScheduler.pauseForTx()
    try {
      const idle = await syncScheduler.quiesceWalletForMutation(walletId)
      if (!idle) {
        throw new Error('Wallet sync did not stop before account inspection')
      }

      await ensureZcashAccountProvisioningSession()

      return backgroundZcashWalletRuntime.previewNextSoftwareAccount(walletId)
    } finally {
      syncScheduler.resumeAfterTx()
    }
  }

  async function handleInspectNextZcashAccountHistory(walletId: string): Promise<{
    derivationIndex: number
    status: 'used' | 'unknown'
    birthdayHeight?: number
  }> {
    const preview = await prepareNextZcashSoftwareAccount(walletId)
    const inspection = await inspectZcashTransparentAccountHistory({
      nodeRpcUrl: getNetworkConfig(DEFAULT_NETWORK).nodeRpcUrl,
      transparentAddress: preview.transparentAddress,
      network: DEFAULT_NETWORK
    })
    return {
      derivationIndex: preview.derivationIndex,
      status: inspection.status,
      ...(inspection.status === 'used' && inspection.birthdayHeight !== null
        ? { birthdayHeight: inspection.birthdayHeight }
        : {})
    }
  }

  async function handleAddWalletAccount(
    walletId: string,
    accountName?: string,
    options: {
      readonly birthdayHeight?: number
      readonly expectedDerivationIndex?: number
    } = {}
  ): Promise<{ accountId: string; credentialStatus: string; nearNamedAccount: boolean }> {
    syncScheduler.pauseForTx()
    try {
      const idle = await syncScheduler.quiesceWalletForMutation(walletId)
      if (!idle) {
        throw new Error('Wallet sync did not stop before account setup')
      }

      await ensureZcashAccountProvisioningSession()

      const accountId = await backgroundZcashWalletRuntime.addNewAccountAuthoritatively(
        walletId,
        accountName,
        options
      )
      const password = backgroundZcashWalletRuntime.getSessionPassword()
      if (!password) throw new Error('Wallet provisioning requires an unlocked session')
      const credentials = await credentialLifecycle.synchronizeRetainedV1(password)
      let nearNamedAccount = false
      try {
        const nearEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)
        if (nearEnabled) {
          const seedPhrase = await SecureStorage.loadWalletSeedPhrase(walletId, password)
          nearNamedAccount = await prepareAddedNearAccount({
            walletId,
            accountId,
            nearEnabled,
            wordCount: nearMnemonicWordCount(seedPhrase)
          })
        }
      } catch {
        logger.warn('NEAR added account setup failed')
      }
      await synchronizeCurrentSoftwareWalletNetworkMetadata()
      syncScheduler.onRequestSync()
      return { accountId, credentialStatus: credentials.status, nearNamedAccount }
    } finally {
      syncScheduler.resumeAfterTx()
    }
  }

  function handleResyncZcashWallet(
    walletId: string,
    accountId: string,
    birthdayHeight: number
  ): Promise<void> {
    const scope = createZcashRecoveryScope(walletId, accountId)
    return scope.assertCurrent().then(() =>
      syncScheduler.runRecoveryStep(walletId, async () => {
        await scope.assertCurrent()
        await ensureZcashAccountProvisioningSession()
        await scope.assertCurrent()
        await backgroundZcashWalletRuntime.resyncZcashWallet(walletId, accountId, birthdayHeight)
      })
    )
  }

  /**
   * Rehydrate state, unlock from the session if needed, restore the account into
   * the wallet core and return it ready for a transaction. Must run inside
   * withTxSyncPause so the account restore isn't blocked by an active sync.
   */
  async function prepareWalletCoreForTx(walletId?: string, accountId?: string, siteBound = false) {
    await rehydrateWalletStore()
    const state = useWalletStore.getState()
    const targetWalletId = walletId || state.currentWalletId
    const targetAccountId = accountId || state.currentAccountId
    if (!targetWalletId) throw new Error('Wallet not initialized')
    if (!targetAccountId) throw new Error('Account not found')
    const selectedAccount = state.getAccount(targetWalletId, targetAccountId)
    if (
      !selectedAccount ||
      !isAccountNetworkEnabled(selectedAccount, state.currentNetwork, 'zcash')
    ) {
      throw new Error('Zcash is not enabled for this account')
    }
    if (siteBound) {
      await backgroundZcashWalletRuntime.prepareDAppAccount(targetWalletId, targetAccountId)
      return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId)
    }
    await credentialLifecycle.assertActiveAccountSupportsChain(
      targetWalletId,
      targetAccountId,
      'zcash'
    )
    await backgroundZcashWalletRuntime.initialize()

    if (!(await credentialSession.hasUnlockSession())) {
      if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
      throw new Error('Wallet locked and no attested credential session is available')
    }
    const targetWallet = state.getWallet(targetWalletId)
    if (!targetWallet) throw new Error('Wallet not found')

    if (backgroundZcashWalletRuntime.getSessionPassword() === null) {
      if (
        !isZcashHardwareKeySource(targetWallet.keySource) &&
        !(await credentialSession.bindZcashCredential(targetWalletId))
      ) {
        await backgroundZcashWalletRuntime.lock().catch(() => {})
        throw new Error('Wallet locked and no attested credential session is available')
      }
      if (
        !(await backgroundZcashWalletRuntime.restoreFromCredentialSession(
          targetWalletId,
          targetAccountId || undefined
        ))
      ) {
        throw new Error('Wallet credential session could not restore the selected account')
      }
    } else if (backgroundZcashWalletRuntime.isLocked() && !(await restoreRuntimeFromSession())) {
      throw new Error('Wallet locked and no attested credential session is available')
    } else if (targetAccountId) {
      await backgroundZcashWalletRuntime.ensureWalletCoreAccount(targetWalletId, targetAccountId)
    }
    await backgroundZcashWalletRuntime.waitForAccountReady(30000)

    return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId || undefined)
  }

  return {
    captureAccountSwitchCompletion,
    handleAddWalletAccount,
    handleInspectNextZcashAccountHistory,
    handleResyncZcashWallet,
    invalidateRecoveryScope,
    prepareWalletCoreForTx,
    withSelectedZcashAccountOperation,
    withZcashAccountOperation
  }
}
