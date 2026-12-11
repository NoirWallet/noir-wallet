import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { dappHandler } from '@/background/dapp/shared/dapp-handler'
import type { HardwarePcztPendingReview } from '@/background/hardware/pczt-flow'
import { ZEC_DECIMALS } from '@/config/wallet'
import { loadTransactions } from '@/lib/indexed-db'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import {
  assertActiveBackgroundAccountScope,
  createZcashAccountOperations
} from '@/background/network/zcash/zcash-account-operations'
import { getZcashAccountScopes } from '@/background/network/zcash/zcash-account-scopes'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { zcashTxMonitor } from '@/background/network/zcash/zcash-tx-monitor'
import { createPcztSigningMessageHandlers } from '@/background/hardware/messages'
import { DEFAULT_NETWORK, getNetworkConfig, getZcashRpcPoolKey } from '@/lib/runtime-network'
import { prepareWalletStoreForUse } from '@/store/wallet-store'
import {
  findChainEndpointOverride,
  getActiveChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import {
  refreshRpcEndpointRegistry,
  RPC_REGISTRY_CACHE_KEY,
  syncActiveRpcEndpointPreferencesFromStorage
} from '@/infrastructure/chains/rpc-endpoints'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'
import { parseTrustedExtensionRuntimeMessage } from '@/lib/runtime-message-security'
import { isZcashOperationAnalyticsContext } from '@/lib/analytics/operations'
import { handleBackgroundZcashTx } from './zcash-transaction-execution'
import { createWalletSyncHandlers } from './sync-messages'
import { createZcashWalletHandlers } from './zcash-wallet-messages'
import { createZcashVotingHandlers } from './zcash-voting-messages'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'

export function createBackgroundZcashTransactionRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  let accountOperations!: ReturnType<typeof createZcashAccountOperations>
  let backgroundInitializationPromise: Promise<void> | null
  let appliedZcashRpcPoolKey: string | undefined
  let zcashTransactionAccountRuntime!: {
    assertActiveAccount: typeof assertActiveBackgroundAccountScope
    prepareAccount: ReturnType<typeof createZcashAccountOperations>['prepareWalletCoreForTx']
  }
  async function assertHardwareDAppBinding(request: HardwareSignRequest): Promise<void> {
    if (context.walletSessionLifecycle.isLockCleanupPending) throw new Error('Wallet is locked')
    if (
      request.kind !== 'send' ||
      !request.origin ||
      !request.dappRequestId ||
      request.authorizationRevision === undefined
    ) {
      throw new Error('Invalid dApp hardware signing request.')
    }
    if (
      !(await dappHandler.isAuthorizedZcashAccountCurrent(
        request.origin,
        request.walletId,
        request.accountId,
        request.authorizationRevision
      ))
    ) {
      throw new Error('This site is no longer authorized. Review the request again.')
    }
  }

  async function ensurePendingHardwareTransactionRecord(
    accountKey: string,
    transactionId: string,
    review: HardwarePcztPendingReview
  ): Promise<void> {
    const transaction = (await loadTransactions(accountKey)).find(
      record => record.id === transactionId
    )
    if (
      !transaction ||
      transaction.status !== 'pending' ||
      transaction.txHash ||
      transaction.backgroundSendStarted ||
      transaction.chainHashes?.length ||
      transaction.destinationTxHash
    ) {
      throw new Error('Transaction record is unavailable or already submitted')
    }
    if (
      transaction.network !== review.network ||
      transaction.type !== review.kind ||
      transaction.timestamp < review.reviewedAt ||
      transaction.amount !== review.amount ||
      transaction.to !== review.to ||
      transaction.fee !== formatBaseUnitDecimalAmount(review.feeZats, ZEC_DECIMALS) ||
      transaction.fromType !== review.fundingSource ||
      (transaction.memo ?? '') !== review.memo ||
      JSON.stringify(transaction.quoteBinding) !== JSON.stringify(review.quoteBinding)
    ) {
      throw new Error('Pending transaction does not match the hardware signing review')
    }
  }

  function createAccountRuntime() {
    zcashTransactionAccountRuntime = {
      assertActiveAccount: assertActiveBackgroundAccountScope,
      prepareAccount: accountOperations.prepareWalletCoreForTx
    }
    return zcashTransactionAccountRuntime
  }

  async function recordUncertainBroadcast(
    accountKey: string,
    transactionId: string,
    txHash: string,
    txHashes: string[] = [txHash]
  ): Promise<void> {
    await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'broadcast',
      id: transactionId,
      hash: txHash,
      hashes: txHashes
    })
  }

  async function executeShield(
    params: Readonly<Record<string, unknown>>,
    runtime: Omit<
      Parameters<typeof handleBackgroundZcashTx>[1],
      'assertActiveAccount' | 'prepareAccount' | 'recordUncertainBroadcast'
    >
  ): Promise<void> {
    const message = parseTrustedExtensionRuntimeMessage({
      ...params,
      type: 'network/sync',
      action: 'tx'
    })
    const {
      action,
      walletId,
      accountId,
      accountKey,
      transactionId,
      marginalFeeZats,
      feeQuoteId,
      analytics
    } = message
    if (
      action !== 'shield' ||
      typeof walletId !== 'string' ||
      typeof accountId !== 'string' ||
      typeof accountKey !== 'string' ||
      typeof transactionId !== 'string'
    ) {
      throw new Error('Invalid Shield transaction')
    }
    await handleBackgroundZcashTx(
      {
        action,
        walletId,
        accountId,
        accountKey,
        transactionId,
        ...(typeof marginalFeeZats === 'number' ? { marginalFeeZats } : {}),
        ...(typeof feeQuoteId === 'string' ? { feeQuoteId } : {}),
        ...(isZcashOperationAnalyticsContext(analytics) ? { analytics } : {})
      },
      { ...runtime, ...createAccountRuntime(), recordUncertainBroadcast }
    )
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createWalletSyncHandlers({
            multichainRuntime: context.multichainRuntime,
            recordUncertainBroadcast,
            rheaSwapTransactionMonitor: peers().swap.rheaSwapTransactionMonitor,
            withZcashAccountOperation: accountOperations.withZcashAccountOperation,
            zcashTransactionAccountRuntime
          })
        ),
        publishRuntimeHandlers(
          createZcashWalletHandlers({
            assertCurrentZcashNetworkEnabled: () =>
              peers().wallet.assertCurrentZcashNetworkEnabled(),
            handleResyncZcashWallet: accountOperations.handleResyncZcashWallet,
            prepareWalletCoreForTx: accountOperations.prepareWalletCoreForTx,
            walletSessionLifecycle: context.walletSessionLifecycle,
            withSelectedZcashAccountOperation: accountOperations.withSelectedZcashAccountOperation,
            withZcashAccountOperation: accountOperations.withZcashAccountOperation
          })
        ),
        publishRuntimeHandlers(
          createPcztSigningMessageHandlers({
            assertHardwareDAppBinding,
            ensurePendingHardwareTransactionRecord,
            multichainRuntime: context.multichainRuntime,
            recordUncertainBroadcast,
            walletSessionLifecycle: context.walletSessionLifecycle,
            zcashTransactionAccountRuntime
          })
        )
      ],
      handlerValidated: [
        publishRuntimeHandlers(
          createZcashVotingHandlers({
            multichainRuntime: context.multichainRuntime,
            prepareWalletCoreForTx: accountOperations.prepareWalletCoreForTx
          })
        )
      ]
    }
  }

  function initializeWasmStartupState() {
    backgroundInitializationPromise = null
  }

  function applyRefreshedZcashRpcPool(fromStorage = false): Promise<void> {
    return accountContextTransition.runActiveOperation(async () => {
      if (context.restart.isRequired() || appliedZcashRpcPoolKey === undefined) return
      if (fromStorage) await syncActiveRpcEndpointPreferencesFromStorage()
      const override = findChainEndpointOverride(
        getActiveChainEndpointSettings(),
        getZcashChainId(DEFAULT_NETWORK)
      )
      if (override?.rpc) return
      const poolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
      if (poolKey === appliedZcashRpcPoolKey) return
      await backgroundZcashWalletRuntime.reloadZcashRpcConnections()
      appliedZcashRpcPoolKey = poolKey
      syncScheduler.onRequestSync()
    })
  }

  function silentInitializeWasm(): Promise<void> {
    if (!backgroundInitializationPromise) {
      backgroundInitializationPromise = performSilentWasmInitialization()
    }
    return backgroundInitializationPromise
  }

  async function performSilentWasmInitialization(): Promise<void> {
    try {
      await context.runtimeNetworkReady
      await prepareWalletStoreForUse()

      peers()
        .swap.crossChainMonitors.restoreStuckWithdrawMonitors(
          getZcashAccountScopes(),
          context.networkServicesReady
        )
        .catch(err => {
          console.warn('[Background] Failed to restore stuck withdraw monitors:', err)
        })

      await backgroundZcashWalletRuntime.initialize()
      await peers().wallet.cleanupCoordinator.resumePendingCleanup()

      appliedZcashRpcPoolKey = getZcashRpcPoolKey(getNetworkConfig(DEFAULT_NETWORK))
      void refreshRpcEndpointRegistry()
        .then(() => applyRefreshedZcashRpcPool())
        .catch(error => {
          console.warn('[Background] RPC registry refresh failed:', error)
        })

      syncScheduler.resumeInterrupted().catch(err => {
        console.warn('[Background] Failed to resume interrupted sync:', err)
      })
    } catch (error) {
      console.warn('[Background] Silent WASM initialization failed:', error)
      throw error
    }
  }

  function initialize() {
    accountOperations = createZcashAccountOperations({
      restoreRuntimeFromSession: () => context.walletSessionLifecycle.restoreRuntimeFromSession(),
      synchronizeCurrentSoftwareWalletNetworkMetadata: () =>
        peers().network.synchronizeCurrentSoftwareWalletNetworkMetadata(),
      isRecoveryUnavailable: () =>
        context.restart.isRequired() || context.walletSessionLifecycle.isLockCleanupPending
    })
    initializeWasmStartupState()
  }

  // The account runtime is read by message handlers, which are registered after Chrome listeners.
  function completeInitialization() {
    createAccountRuntime()
  }

  function handleAlarm(name: string): boolean {
    if (name !== 'zcash-tx-monitor-alarm') return false
    zcashTxMonitor.handleAlarm().catch(console.warn)
    return true
  }

  function handleStorageChange(
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: chrome.storage.AreaName
  ) {
    if (areaName === 'local' && changes[RPC_REGISTRY_CACHE_KEY]?.newValue !== undefined) {
      void applyRefreshedZcashRpcPool(true).catch(error => {
        console.warn('[Background] RPC registry reload failed:', error)
      })
    }
  }

  return {
    get captureAccountSwitchCompletion() {
      return accountOperations.captureAccountSwitchCompletion
    },
    get handleAddWalletAccount() {
      return accountOperations.handleAddWalletAccount
    },
    get handleInspectNextZcashAccountHistory() {
      return accountOperations.handleInspectNextZcashAccountHistory
    },
    get handleResyncZcashWallet() {
      return accountOperations.handleResyncZcashWallet
    },
    get invalidateRecoveryScope() {
      return accountOperations.invalidateRecoveryScope
    },
    get prepareWalletCoreForTx() {
      return accountOperations.prepareWalletCoreForTx
    },
    get withSelectedZcashAccountOperation() {
      return accountOperations.withSelectedZcashAccountOperation
    },
    get withZcashAccountOperation() {
      return accountOperations.withZcashAccountOperation
    },
    assertHardwareDAppBinding,
    ensurePendingHardwareTransactionRecord,
    recordUncertainBroadcast,
    createAccountRuntime,
    executeShield,
    silentInitializeWasm,
    applyRefreshedZcashRpcPool,
    initialize,
    completeInitialization,
    handleAlarm,
    handleStorageChange,
    createMessageHandlers,
    get transactionAccountRuntime() {
      return zcashTransactionAccountRuntime
    }
  }
}
