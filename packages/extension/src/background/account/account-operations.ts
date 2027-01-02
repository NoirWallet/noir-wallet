import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/infrastructure/chains/runtime-network'
import { backgroundState } from '../bootstrap/runtime-state'
import { synchronizeCurrentSoftwareWalletNetworkMetadata } from '../wallet/software-network-metadata'
import { walletStorageRepository } from '../bootstrap/context'
import { restoreBackgroundZcashRuntimeFromSession } from '../dapp/dapp-entry'
import { handleAccountSwitched } from '../wallet/session-transitions'
import { zcashAccounts as backgroundZcashWalletRuntime } from '../bootstrap/chain-runtime'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { credentialSession } from '../wallet/credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import {
  isAccountNetworkEnabled,
  parseSelectedNetworkFamilies,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import { retainedWalletSwitchRoute } from '@/core/wallet/retained-wallet-switch-route'
import { inspectZcashTransparentAccountHistory } from '@/services/chains/zcash/zcash-account-history'
import { softwareAccountPreviewIndexes } from '@/core/wallet/account-index'
import { isSoftwareAccountPathFamily } from '@/core/wallet/software-account-path'
import {
  previewSoftwareAccountFamilyAddresses,
  releasedSoftwareAccountFamilies
} from '../wallet/software-account-address-preview'
import { importPrivateKeyWallet } from '../wallet/private-key-wallet'
import { restoreAccountIncognitoSetup } from '../wallet/incognito-setup-retention'
import { switchActiveAccountPersistently } from './account-switch'
import { accountContextTransition } from './account-context-transition'
import { pendingRequestsManager } from '../surface/pending-requests'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { rehydrateWalletStore, useWalletStore, flushWalletStore } from '@/store/wallet-store'
import { waitForAccountDataHydration } from '@/store/account-data-store'
import { syncScheduler, withSyncPriority } from '../sync/sync-scheduler'
import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'

export function withZcashAccountOperation<T>(
  walletId: string,
  operation: () => Promise<T>
): Promise<T> {
  return accountContextTransition.runActiveOperationWhenReady(
    whenReady => syncScheduler.withPaymentWindow(walletId, whenReady),
    operation
  )
}

export async function withSelectedZcashAccountOperation<T>(
  expectedWalletId: string | undefined,
  operation: (walletId: string, accountId: string, accountKey: string) => Promise<T>,
  whenReady?: (core: ZcashWalletCore) => Promise<T>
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
  if (whenReady) {
    const ready = await accountContextTransition.runActiveOperation(async () => {
      await assertActiveBackgroundAccountScope(currentWalletId, currentAccountId, accountKey)
      if (
        !(await credentialSession.hasUnlockSession()) ||
        backgroundState.walletLockCleanupPending
      ) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }
      const core = backgroundZcashWalletRuntime.getReadyAccountCore(
        currentWalletId,
        currentAccountId
      )
      return core ? { result: await whenReady(core) } : null
    })
    if (ready) return ready.result
  }
  return withZcashAccountOperation(currentWalletId, async () => {
    await assertActiveBackgroundAccountScope(currentWalletId, currentAccountId, accountKey)
    return operation(currentWalletId, currentAccountId, accountKey)
  })
}

export async function ensureZcashAccountProvisioningSession(): Promise<void> {
  await rehydrateWalletStore()
  await backgroundZcashWalletRuntime.initialize()
  if (!(await credentialSession.hasUnlockSession())) {
    if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  if (
    backgroundZcashWalletRuntime.isLocked() &&
    !(await restoreBackgroundZcashRuntimeFromSession())
  ) {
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

export async function withSoftwareAccountInspection<T>(
  walletId: string,
  operation: () => Promise<T>
): Promise<T> {
  syncScheduler.pauseForTx()
  try {
    const idle = await syncScheduler.quiesceWalletForMutation(walletId)
    if (!idle) {
      throw new Error('Wallet sync did not stop before account inspection')
    }
    await ensureZcashAccountProvisioningSession()
    return await operation()
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

export async function prepareNextZcashSoftwareAccount(
  walletId: string,
  derivationIndex?: number
): Promise<{
  derivationIndex: number
  transparentAddress: string
}> {
  return withSoftwareAccountInspection(walletId, () =>
    derivationIndex === undefined
      ? backgroundZcashWalletRuntime.previewNextSoftwareAccount(walletId)
      : backgroundZcashWalletRuntime.previewSoftwareAccountAtIndex(walletId, derivationIndex)
  )
}

export async function handleGetSoftwareAccountDraft(walletId: string): Promise<{
  derivationIndex: number
  occupiedIndexes: readonly number[]
}> {
  return withSoftwareAccountInspection(walletId, () =>
    backgroundZcashWalletRuntime.readSoftwareAccountDraft(walletId)
  )
}

export async function handlePreviewSoftwareAccountAddresses(
  walletId: string,
  family: unknown,
  indexes: unknown
): Promise<readonly { readonly index: number; readonly address: string }[]> {
  if (!isSoftwareAccountPathFamily(family) || !releasedSoftwareAccountFamilies().has(family)) {
    throw new Error('Selected network is unavailable')
  }
  if (!Array.isArray(indexes)) throw new Error('Invalid Zcash account derivation index')
  const requested = softwareAccountPreviewIndexes(indexes)
  return withSoftwareAccountInspection(walletId, () =>
    family === 'zcash'
      ? backgroundZcashWalletRuntime.previewZcashUnifiedAddresses(walletId, requested)
      : previewSoftwareAccountFamilyAddresses({ walletId, family, indexes: requested })
  )
}

export async function handleInspectNextZcashAccountHistory(
  walletId: string,
  derivationIndex?: number
): Promise<{
  derivationIndex: number
  status: 'used' | 'unknown'
  birthdayHeight?: number
}> {
  const preview = await prepareNextZcashSoftwareAccount(walletId, derivationIndex)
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

export async function handleAddWalletAccount(
  walletId: string,
  accountName?: string,
  options: {
    readonly birthdayHeight?: number
    readonly expectedDerivationIndex?: number
    readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  } = {}
): Promise<{ accountId: string; credentialStatus: string; nearNamedAccount: boolean }> {
  const selectedNetworkFamilies =
    options.selectedNetworkFamilies === undefined
      ? undefined
      : parseSelectedNetworkFamilies(options.selectedNetworkFamilies)
  if (
    selectedNetworkFamilies &&
    !selectedNetworkFamilies.every(family =>
      isNewWalletFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__)
    )
  ) {
    throw new Error('Selected network is unavailable')
  }
  syncScheduler.pauseForTx()
  try {
    const idle = await syncScheduler.quiesceWalletForMutation(walletId)
    if (!idle) {
      throw new Error('Wallet sync did not stop before account setup')
    }

    await ensureZcashAccountProvisioningSession()

    let accountId: string
    credentialSession.holdDescriptorRemoval()
    try {
      accountId = await backgroundZcashWalletRuntime.addNewAccountAuthoritatively(
        walletId,
        accountName,
        selectedNetworkFamilies ? { ...options, selectedNetworkFamilies } : options
      )
    } finally {
      credentialSession.releaseDescriptorRemoval()
    }
    await synchronizeCurrentSoftwareWalletNetworkMetadata()
    await restoreAccountIncognitoSetup({
      network: DEFAULT_NETWORK,
      keyDomainId: walletId,
      accountId
    })
    syncScheduler.onRequestSync()
    return { accountId, credentialStatus: 'synchronized', nearNamedAccount: false }
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

useWalletStore.subscribe((state, previous) => {
  if (
    state.currentNetwork !== previous.currentNetwork ||
    state.currentWalletId !== previous.currentWalletId ||
    state.currentAccountId !== previous.currentAccountId
  )
    backgroundState.zcashRecoveryScopeVersion++
})

export function createZcashRecoveryScope(walletId: string, accountId: string) {
  const network = backgroundZcashWalletRuntime.getNetwork()
  const scopeVersion = backgroundState.zcashRecoveryScopeVersion
  const accountKey = buildAccountKey(network, walletId, accountId)
  const isCurrent = () => {
    const state = useWalletStore.getState()
    return (
      !backgroundState.networkRestartRequired &&
      !backgroundState.walletLockCleanupPending &&
      backgroundState.zcashRecoveryScopeVersion === scopeVersion &&
      state.currentNetwork === network &&
      state.currentWalletId === walletId &&
      state.currentAccountId === accountId
    )
  }
  return {
    walletId,
    accountId,
    network,
    scopeVersion,
    isCurrent,
    assertCurrent: async () => {
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      if (!(await credentialSession.hasUnlockSession()) || !isCurrent()) {
        throw new Error('Unlock this wallet to recover Zcash.')
      }
    }
  }
}

export function captureAccountSwitchCompletion(walletId: string, accountId: string): () => void {
  const { isCurrent } = createZcashRecoveryScope(walletId, accountId)
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Account switch was superseded. Please try again.')
  }
  assertCurrent()
  return assertCurrent
}

export async function finishReimportedAccountSwitch(
  walletId: string,
  accountId: string
): Promise<void> {
  const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
  await accountContextTransition.invalidateExcept({ walletId, accountId })
  assertCurrent()
  pendingRequestsManager.cancelExceptContext(walletId, accountId)
  syncScheduler.onAccountSwitched(walletId)
  await handleAccountSwitched()
  assertCurrent()
}

export async function handleResyncZcashWallet(
  scope: ReturnType<typeof createZcashRecoveryScope>,
  birthdayHeight: number
): Promise<void> {
  await scope.assertCurrent()
  await ensureZcashAccountProvisioningSession()
  await scope.assertCurrent()
  await backgroundZcashWalletRuntime.resyncZcashWallet(
    scope.walletId,
    scope.accountId,
    birthdayHeight
  )
}

export async function selectNativeActiveAccount(walletId: string, accountId: string) {
  return accountContextTransition.runActiveOperation(async () => {
    const selection = await credentialLifecycle.selectActiveAccount(walletId, accountId)
    if (selection.status === 'storage-v2-inactive') throw new Error('Wallet not found')
    await synchronizeNativeActiveAccount(walletId, accountId, selection.generationId)
    return {
      selectionStatus: selection.status,
      generationId: selection.generationId,
      sourceGenerationId: selection.sourceGenerationId
    }
  })
}

export async function handleSwitchWalletAccount(walletId: string, accountId: string) {
  await Promise.all([rehydrateWalletStore(), waitForAccountDataHydration()])
  await backgroundZcashWalletRuntime.initialize()
  if (!(await credentialSession.hasUnlockSession()) || backgroundState.walletLockCleanupPending) {
    if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
    throw new Error('Wallet is locked. Please unlock and try again.')
  }

  const reuseScan = backgroundZcashWalletRuntime.canSwitchDuringSync(walletId, accountId)
  const select = async () => {
    const walletState = useWalletStore.getState()
    const wallet = walletState.getWallet(walletId)
    if (!wallet) return selectNativeActiveAccount(walletId, accountId)
    const activePointer = await walletStorageRepository.getActivePointer()
    const snapshot = activePointer
      ? await walletStorageRepository.getSnapshot(activePointer.generationId)
      : null
    const route = retainedWalletSwitchRoute({
      walletAccountIds: wallet.accounts.map(account => account.id),
      snapshotAccounts: snapshot?.accounts ?? [],
      walletId,
      accountId
    })
    if (route === 'storage-v2') return selectNativeActiveAccount(walletId, accountId)
    const account = walletState.getAccount(walletId, accountId)
    if (
      account &&
      isAccountNetworkEnabled(account, walletState.currentNetwork, 'zcash') &&
      !isZcashHardwareKeySource(wallet.keySource) &&
      backgroundZcashWalletRuntime.needsSyncCredential(walletId)
    ) {
      if (!(await credentialSession.bindZcashCredential(walletId))) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }
      if (!(await backgroundZcashWalletRuntime.restoreFromCredentialSession(walletId, accountId))) {
        throw new Error('Wallet credential session could not restore the selected account')
      }
    }
    const selection = await switchActiveAccountPersistently(walletId, accountId, reuseScan)
    const assertCurrent = captureAccountSwitchCompletion(walletId, accountId)
    pendingRequestsManager.cancelExceptContext(walletId, accountId)
    assertCurrent()
    await handleAccountSwitched({ generationId: selection.generationId })
    assertCurrent()
    if (!reuseScan || !backgroundZcashWalletRuntime.canSwitchDuringSync(walletId, accountId)) {
      syncScheduler.onAccountSwitched(walletId)
    }
    return {
      selectionStatus: selection.status,
      generationId: selection.generationId,
      sourceGenerationId: selection.sourceGenerationId
    }
  }
  return reuseScan ? select() : withSyncPriority(select)
}

export async function synchronizeNativeActiveAccount(
  walletId: string,
  accountId: string,
  generationId?: string
): Promise<void> {
  useWalletStore.getState().clearCurrentAccount()
  backgroundZcashWalletRuntime.synchronizeActiveWalletFromStore()
  await flushWalletStore()
  syncScheduler.onZcashAccountUnavailable()
  pendingRequestsManager.cancelExceptContext(walletId, accountId)
  await handleAccountSwitched({ generationId })
}

export async function handleImportPrivateKeyWallet(input: {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyFamily
  readonly displayName: string
}) {
  return withSyncPriority(async () => {
    const result = await importPrivateKeyWallet(input)
    await restoreAccountIncognitoSetup({
      network: DEFAULT_NETWORK,
      keyDomainId: result.keyDomainId,
      accountId: result.accountId
    })
    await synchronizeNativeActiveAccount(result.keyDomainId, result.accountId)
    return result
  })
}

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
