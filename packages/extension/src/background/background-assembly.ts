import { initializeAnalyticsReporting } from '@/background/analytics/reporter'
import { createMessageDispatcher } from '@/background/message-dispatch'
import { createMessageListener } from '@/background/message-listener'
import { createDappRequestHandlers } from '@/background/dapp/provider-requests-messages'
import { createZcashVotingHandlers } from '@/background/wallet/zcash-voting-messages'
import { createLedgerSigningHandlers } from '@/background/hardware/ledger-signing-messages'
import { createNymPrivateFetchHandlers } from '@/background/platform/nym-private-fetch-messages'
import { createWorkerHandlers } from '@/background/platform/worker-messages'
import { createWalletSyncHandlers } from '@/background/wallet/sync-messages'
import { createDisplayModeHandlers } from '@/background/platform/display-mode-messages'
import { diagnosticLogHandlers } from '@/background/platform/diagnostic-log-messages'
import { analyticsHandlers } from '@/background/analytics/messages'
import { createWalletSessionHandlers } from '@/background/wallet/session-messages'
import { createNetworkSettingsHandlers } from '@/background/network/network-settings-messages'
import { createPrivacySettingsHandlers } from '@/background/platform/privacy-settings-messages'
import { createTransactionRecordHandlers } from '@/background/transactions/transaction-records-messages'
import { createWalletAssetHandlers } from '@/background/wallet/asset-management-messages'
import { createWalletAccountHandlers } from '@/background/wallet/account-messages'
import { createEvmConfirmationEstimateHandlers } from '@/background/transactions/evm-confirmation-estimate-messages'
import { createWalletCredentialHandlers } from '@/background/wallet/credential-messages'
import { createDappConnectionHandlers } from '@/background/dapp/site-connections-messages'
import { createZcashWalletHandlers } from '@/background/wallet/zcash-wallet-messages'
import { createHardwareProvisioningHandlers } from '@/background/hardware/provisioning-messages'
import { createApprovalReviewHandlers } from '@/background/approvals/approval-review-messages'
import { createPcztSigningHandlers } from '@/background/hardware/pczt-signing-messages'
import { WALLET_CONFIG } from '@/config/wallet'
import { initializeRuntimeNetwork, isRuntimeNetworkInitialized } from '@/lib/runtime-network'
import { appendDiagnosticLog, logger } from '@/lib/logger'
import { initializeWalletBalanceSync } from '@/background/wallet/balance-sync-runtime'
import { initializeExtensionUpdates } from '@/background/platform/extension-update'
import { forwardNymPrivateFetchToOffscreen } from '@/core/worker/client'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { setNymPrivateFetchRelay } from '@/core/nym/private-fetch-relay'
import { SETTINGS_STORAGE_KEY, resolvePersistedAutoLockMs } from '@/lib/wallet-settings-storage'
import { credentialLifecycle } from '@/background/wallet/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { createPortfolioHandlers } from '@/background/wallet/portfolio-messages'
import { setObservationPriceReader } from '@/background/analytics/observations'
import { createBackgroundSwapService } from '@/services/swap/background'
import { createShieldMessageHandlers } from './confidential/messages'
import { createSwapServiceMessageHandlers } from './swap/service-messages'
import { createNearAccountHandlers } from './near/messages'
import { intentsProgressHandlers } from './transactions/intents-progress-messages'
import { createSwapShieldRuntime } from './swap/swap-shield-runtime'
import { resumeNearAccountCreation } from './near/near-account-messages'
import { cancelNearAccessKeyWork, resumeNearAccessKeyWork } from './near/near-access-key-messages'
import { registerNearAccessKeyCancellation } from './near/access-key-lifecycle'
import { type AssetDefinitionInput } from '@/core/chains/registry'
import { ChromeSessionEvmPendingTransferStore } from '@/infrastructure/chains/evm'
import { createEvmTransferHandlers } from '@/background/transactions/transfer/evm-transfer-messages'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { ChromeConfidentialFundingStore } from '@/services/shield/providers/near-confidential/background/store'
import {
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { registerEvmDAppSendQueueNotification } from '@/background/dapp/evm-dapp'
import { EvmDAppNetworkSwitchCoordinator } from '@/background/dapp/evm-dapp-network-switch'
import { createBitcoinTransferHandlers } from '@/background/transactions/transfer/bitcoin-transfer-messages'
import { ChromeSessionBitcoinPendingTransferStore } from '@/infrastructure/chains/bitcoin'
import { ChainEndpointSettingsCoordinator } from '@/background/network/chain-endpoint-settings'
import { ChromeSessionSolanaPendingTransferStore } from '@/infrastructure/chains/solana'
import { ChromeSessionNearPendingTransferStore } from '@/infrastructure/chains/near'
import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import {
  NEAR_CHAIN_FEATURE_FLAG,
  SOLANA_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'
import { createSolanaTransferHandlers } from '@/background/transactions/transfer/solana-transfer-messages'
import { createNearTransferHandlers } from '@/background/transactions/transfer/near-transfer-messages'
import { registerLedgerSigningTabLifecycle } from '@/background/hardware/ledger-signing-coordinator'
import { registerKeystoneEvmSigningTabLifecycle } from '@/background/hardware/keystone-evm-message-signing'
import type {
  NearIntentsToken,
  IntentsProtocolAssetPriceMapping
} from '@/services/clients/near-intents/types'
import { createBackgroundWalletRuntime } from './wallet/background-wallet-runtime'
import { createBackgroundPortfolioRuntime } from './wallet/background-portfolio-runtime'
import { createBackgroundActivityRuntime } from './activity/background-activity-runtime'
import { createBackgroundSwapRuntime } from './swap/background-swap-runtime'
import { createBackgroundDappRuntime } from './dapp/background-dapp-runtime'
import { createBackgroundNetworkRuntime } from './network/background-network-runtime'
import { createBackgroundZcashTransactionRuntime } from './transactions/background-zcash-transaction-runtime'
import { createBackgroundPrivacyRuntime } from './platform/background-privacy-runtime'
import { createBackgroundStartupRuntime } from './platform/background-startup-runtime'
import {
  createBackgroundEvents,
  type BackgroundEventRegistrars
} from './platform/background-events'

function startBackground(register: BackgroundEventRegistrars) {
  registerNearAccessKeyCancellation(cancelNearAccessKeyWork)
  const backgroundWalletRuntime = createBackgroundWalletRuntime({
    get activityNotifications() {
      return activityNotifications
    },
    get balanceStore() {
      return balanceStore
    },
    get captureAccountSwitchCompletion() {
      return captureAccountSwitchCompletion
    },
    get confidentialFundingStore() {
      return confidentialFundingStore
    },
    get invalidateRecoveryScope() {
      return invalidateRecoveryScope
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get multichainStartupReady() {
      return multichainStartupReady
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get notifyEvmAccountsChanged() {
      return notifyEvmAccountsChanged
    },
    get readAutoLockDuration() {
      return readAutoLockDuration
    },
    get rheaSwapTransactionMonitor() {
      return rheaSwapTransactionMonitor
    },
    get synchronizeCurrentSoftwareWalletNetworkMetadata() {
      return synchronizeCurrentSoftwareWalletNetworkMetadata
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    },
    get walletStorageRepository() {
      return walletStorageRepository
    }
  })
  const {
    readActiveWalletScope,
    areSolanaOperationsEnabled,
    areNearOperationsEnabled,
    assertCurrentZcashNetworkEnabled,
    assertViewingKeyExportAvailable,
    handleAccountSwitched,
    handleWalletCreated,
    resolveEnabledPrivateKeyChainFamily,
    resolveEnabledPrivateKeyExportChainId
  } = backgroundWalletRuntime

  const backgroundPortfolioRuntime = createBackgroundPortfolioRuntime({
    get assetPriceStore() {
      return assetPriceStore
    },
    get balanceStore() {
      return balanceStore
    },
    get bitcoinFeatureRuntimePolicy() {
      return bitcoinFeatureRuntimePolicy
    },
    get intentsProtocolAssets() {
      return intentsProtocolAssets
    },
    set intentsProtocolAssets(value) {
      intentsProtocolAssets = value
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get multichainStartupReady() {
      return multichainStartupReady
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get readAssetPrices() {
      return readAssetPrices
    },
    get refreshMultichainRuntimeForUserAssets() {
      return refreshMultichainRuntimeForUserAssets
    },
    get runtimeNetworkReady() {
      return runtimeNetworkReady
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    }
  })
  const { readTokenDisplayPolicy, refreshAssetPrices, refreshDetectedEvmAssetsForActiveAccount } =
    backgroundPortfolioRuntime

  const backgroundActivityRuntime = createBackgroundActivityRuntime({
    get activityNotifications() {
      return activityNotifications
    },
    get balanceStore() {
      return balanceStore
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get readActiveWalletScope() {
      return readActiveWalletScope
    },
    get readAssetPrices() {
      return readAssetPrices
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    },
    get walletStorageRepository() {
      return walletStorageRepository
    }
  })

  const backgroundSwapRuntime = createBackgroundSwapRuntime({
    get balanceStore() {
      return balanceStore
    },
    get areNearOperationsEnabled() {
      return areNearOperationsEnabled
    },
    get areSolanaOperationsEnabled() {
      return areSolanaOperationsEnabled
    },
    get bitcoinFeatureRuntimePolicy() {
      return bitcoinFeatureRuntimePolicy
    },
    get evmFeatureRuntimePolicy() {
      return evmFeatureRuntimePolicy
    },
    get intentsFullCatalogTokens() {
      return intentsFullCatalogTokens
    },
    set intentsFullCatalogTokens(value) {
      intentsFullCatalogTokens = value
    },
    get intentsProtocolAssetIds() {
      return intentsProtocolAssetIds
    },
    set intentsProtocolAssetIds(value) {
      intentsProtocolAssetIds = value
    },
    get intentsProtocolAssets() {
      return intentsProtocolAssets
    },
    set intentsProtocolAssets(value) {
      intentsProtocolAssets = value
    },
    get intentsProtocolCatalogKey() {
      return intentsProtocolCatalogKey
    },
    set intentsProtocolCatalogKey(value) {
      intentsProtocolCatalogKey = value
    },
    get intentsProtocolPriceMappings() {
      return intentsProtocolPriceMappings
    },
    set intentsProtocolPriceMappings(value) {
      intentsProtocolPriceMappings = value
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get readActiveWalletScope() {
      return readActiveWalletScope
    },
    get refreshAssetPrices() {
      return refreshAssetPrices
    },
    get refreshDetectedEvmAssetsForActiveAccount() {
      return refreshDetectedEvmAssetsForActiveAccount
    }
  })
  const {
    resolvePrivateWithdrawRefundAddress,
    readDirectoryNearPrivateExecutionAddress,
    refreshMultichainRuntimeForUserAssets,
    getStartupSwapChainIds,
    refreshIntentsProtocolAssets,
    revealSettledSwapDestinationAsset
  } = backgroundSwapRuntime

  const backgroundDappRuntime = createBackgroundDappRuntime({
    get chainEndpointSettingsCoordinator() {
      return chainEndpointSettingsCoordinator
    },
    get evmDAppNetworkSwitchCoordinator() {
      return evmDAppNetworkSwitchCoordinator
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get multichainStartupReady() {
      return multichainStartupReady
    },
    get promptUnlock() {
      return promptUnlock
    }
  })
  const {
    handleEvmDAppNetworkRequest,
    notifyEvmSiteChainChanged,
    notifyEvmAccountsChanged,
    ensureDAppHandlerReady,
    requireActiveDAppExecutionModeScope
  } = backgroundDappRuntime

  const backgroundNetworkRuntime = createBackgroundNetworkRuntime({
    get accountNetworksPeaDerivation() {
      return accountNetworksPeaDerivation
    },
    get activityNotifications() {
      return activityNotifications
    },
    get areNearOperationsEnabled() {
      return areNearOperationsEnabled
    },
    get areSolanaOperationsEnabled() {
      return areSolanaOperationsEnabled
    },
    get assetPriceStore() {
      return assetPriceStore
    },
    get balanceStore() {
      return balanceStore
    },
    get bitcoinFeatureRuntimePolicy() {
      return bitcoinFeatureRuntimePolicy
    },
    get chainEndpointSettingsCoordinator() {
      return chainEndpointSettingsCoordinator
    },
    get confidentialFundingStore() {
      return confidentialFundingStore
    },
    get dispatchDAppChainRequest() {
      return dispatchDAppChainRequest
    },
    get evmFeatureRuntimePolicy() {
      return evmFeatureRuntimePolicy
    },
    get handleEvmDAppNetworkRequest() {
      return handleEvmDAppNetworkRequest
    },
    get intentsFullCatalogTokens() {
      return intentsFullCatalogTokens
    },
    set intentsFullCatalogTokens(value) {
      intentsFullCatalogTokens = value
    },
    get intentsProtocolAssets() {
      return intentsProtocolAssets
    },
    set intentsProtocolAssets(value) {
      intentsProtocolAssets = value
    },
    get intentsProtocolPriceMappings() {
      return intentsProtocolPriceMappings
    },
    set intentsProtocolPriceMappings(value) {
      intentsProtocolPriceMappings = value
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get nearBetaEnabled() {
      return nearBetaEnabled
    },
    get NETWORK_MODE_RESTART_ALARM() {
      return NETWORK_MODE_RESTART_ALARM
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get networkSwitchBitcoinDerivation() {
      return networkSwitchBitcoinDerivation
    },
    get networkSwitchBitcoinPending() {
      return networkSwitchBitcoinPending
    },
    get networkSwitchEvmPending() {
      return networkSwitchEvmPending
    },
    get networkSwitchNearPending() {
      return networkSwitchNearPending
    },
    get networkSwitchSolanaPending() {
      return networkSwitchSolanaPending
    },
    get notifyEvmSiteChainChanged() {
      return notifyEvmSiteChainChanged
    },
    get readDirectoryNearPrivateExecutionAddress() {
      return readDirectoryNearPrivateExecutionAddress
    },
    get readTokenDisplayPolicy() {
      return readTokenDisplayPolicy
    },
    get requireCurrentPrivateSwapQuote() {
      return requireCurrentPrivateSwapQuote
    },
    get rheaSwapEvmSignatureCoordinator() {
      return rheaSwapEvmSignatureCoordinator
    },
    get rheaSwapService() {
      return rheaSwapService
    },
    get runtimeNetworkReady() {
      return runtimeNetworkReady
    },
    get solanaBetaEnabled() {
      return solanaBetaEnabled
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    }
  })
  const {
    synchronizeCurrentSoftwareWalletNetworkMetadata,
    applyChainEndpointSettings,
    switchGlobalNetworkMode
  } = backgroundNetworkRuntime

  const backgroundZcashTransactionRuntime = createBackgroundZcashTransactionRuntime({
    get prepareWalletCoreForTx() {
      return prepareWalletCoreForTx
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    }
  })
  const {
    assertHardwareDAppBinding,
    ensurePendingHardwareTransactionRecord,
    recordUncertainBroadcast
  } = backgroundZcashTransactionRuntime

  const backgroundPrivacyRuntime = createBackgroundPrivacyRuntime()
  const { applyLatestZeroIndexerRuntime, enqueueZeroIndexerUpdate, getNymPrewarmOrigins } =
    backgroundPrivacyRuntime

  const backgroundStartupRuntime = createBackgroundStartupRuntime({
    get backgroundAutoLock() {
      return backgroundAutoLock
    },
    get backgroundNetworkServicesReady() {
      return backgroundNetworkServicesReady
    },
    get crossChainMonitors() {
      return crossChainMonitors
    },
    get getStartupSwapChainIds() {
      return getStartupSwapChainIds
    },
    get LEGACY_EXTENSION_PERMISSIONS() {
      return LEGACY_EXTENSION_PERMISSIONS
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get multichainStartupReady() {
      return multichainStartupReady
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get refreshIntentsProtocolAssets() {
      return refreshIntentsProtocolAssets
    },
    get rheaSwapEvmSignatureCoordinator() {
      return rheaSwapEvmSignatureCoordinator
    },
    get rheaSwapService() {
      return rheaSwapService
    },
    get rheaSwapTransactionMonitor() {
      return rheaSwapTransactionMonitor
    },
    get runtimeNetworkReady() {
      return runtimeNetworkReady
    },
    get trustedStorageAccessReady() {
      return trustedStorageAccessReady
    },
    get walletCleanupCoordinator() {
      return walletCleanupCoordinator
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    }
  })
  const { getZcashAccountScopes, silentInitializeWasm, applyRefreshedZcashRpcPool } =
    backgroundStartupRuntime

  const backgroundEvents = createBackgroundEvents({
    get activityNotifications() {
      return activityNotifications
    },
    get applyRefreshedZcashRpcPool() {
      return applyRefreshedZcashRpcPool
    },
    get assetPriceStore() {
      return assetPriceStore
    },
    get backgroundAutoLock() {
      return backgroundAutoLock
    },
    get balanceStore() {
      return balanceStore
    },
    get combinedEvmSwap() {
      return combinedEvmSwap
    },
    get crossChainMonitors() {
      return crossChainMonitors
    },
    get multichainRuntime() {
      return multichainRuntime
    },
    get multichainStartupReady() {
      return multichainStartupReady
    },
    get NETWORK_MODE_RESTART_ALARM() {
      return NETWORK_MODE_RESTART_ALARM
    },
    get networkRestartRequired() {
      return networkRestartRequired
    },
    set networkRestartRequired(value) {
      networkRestartRequired = value
    },
    get refreshIntentsProtocolAssets() {
      return refreshIntentsProtocolAssets
    },
    get runtimeNetworkReady() {
      return runtimeNetworkReady
    },
    get silentInitializeWasm() {
      return silentInitializeWasm
    },
    get walletSessionLifecycle() {
      return walletSessionLifecycle
    }
  })

  // Background txid lookups reach the offscreen tunnel directly instead of messaging themselves.
  if (NYM_PRIVATE_BROADCAST.available) setNymPrivateFetchRelay(forwardNymPrivateFetchToOffscreen)

  const MULTICHAIN_WORKER_RPC_METHODS = new Set(['multichain.execute', 'multichain.abort'])

  if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__) {
    MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-execute')
    MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-restart')
  }

  const runtimeNetworkReady = initializeRuntimeNetwork()

  const evmFeatureRuntimePolicy = resolveEvmFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__)

  const bitcoinFeatureRuntimePolicy = resolveBitcoinFeatureRuntimePolicy(
    __ENABLED_CHAIN_FEATURE_FLAGS__
  )

  const solanaBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(SOLANA_CHAIN_FEATURE_FLAG)

  const nearBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)

  const balanceStore = backgroundPortfolioRuntime.createBalanceStore()

  const walletStorageRepository = backgroundWalletRuntime.createWalletStorageRepository()

  const activityNotifications = backgroundActivityRuntime.createNotifications()

  backgroundActivityRuntime.configureSwapReceiptRefresh()

  backgroundActivityRuntime.observeTransactionGraphs()

  backgroundActivityRuntime.observeLegacyTransactions()

  const assetPriceStore = backgroundPortfolioRuntime.createAssetPriceStore()

  const readAssetPrices = () => assetPriceStore.then(store => store.readCached())

  setObservationPriceReader(readAssetPrices)

  const activityHandlers = backgroundActivityRuntime.createMessageHandlers()

  const swapShieldRuntime = createSwapShieldRuntime(() => multichainRuntime)
  const {
    rheaSwapService,
    combinedEvmSwap,
    rheaSwapTransactionMonitor,
    rheaSwapEvmSignatureCoordinator,
    requireCurrentPrivateSwapQuote
  } = createBackgroundSwapService({
    readActiveWalletScope,
    networkRestartRequired: () => networkRestartRequired,
    walletLockCleanupPending: () => walletSessionLifecycle.isLockCleanupPending,
    readAccountCatalog: swapShieldRuntime.readAccountCatalog,
    resolvePrivateWithdrawRefundAddress,
    runtime: swapShieldRuntime,
    balanceStore,
    getZcashAccountScopes,
    revealSettledSwapDestinationAsset
  })

  const confidentialFundingStore = new ChromeConfidentialFundingStore()

  let intentsProtocolAssets: readonly AssetDefinitionInput[] = Object.freeze([])

  let intentsFullCatalogTokens: readonly NearIntentsToken[] = Object.freeze([])

  let intentsProtocolAssetIds: readonly string[] = Object.freeze([])

  let intentsProtocolPriceMappings: readonly IntentsProtocolAssetPriceMapping[] = Object.freeze([])

  let intentsProtocolCatalogKey = ''

  const chainEndpointSettingsCoordinator = new ChainEndpointSettingsCoordinator()

  const evmDAppNetworkSwitchCoordinator = new EvmDAppNetworkSwitchCoordinator()

  const networkSwitchBitcoinDerivation = new BitcoinMultichainDerivationClient({
    credentials: credentialSession
  })

  const accountNetworksPeaDerivation = new EvmMultichainSigningClient({
    credentials: credentialSession
  })

  const networkSwitchEvmPending = new ChromeSessionEvmPendingTransferStore()

  const networkSwitchBitcoinPending = new ChromeSessionBitcoinPendingTransferStore()

  const networkSwitchSolanaPending = new ChromeSessionSolanaPendingTransferStore()

  const networkSwitchNearPending = new ChromeSessionNearPendingTransferStore()

  let networkRestartRequired = false

  const NETWORK_MODE_RESTART_ALARM = 'network-mode-restart'

  const multichainRuntime = backgroundNetworkRuntime.createMultichainRuntime({
    swapShieldRuntime,
    assertActiveAccountScope: (...args) =>
      zcashTransactionAccountRuntime.assertActiveAccount(...args),
    prepareWalletCore: async (walletId, accountId) => {
      await prepareWalletCoreForTx(walletId, accountId)
    },
    executeZcashTransaction: params =>
      backgroundZcashTransactionRuntime.executeShield(params, {
        withAccountOperation: withZcashAccountOperation,
        getConfidentialFundingCoordinator: () => multichainRuntime.confidentialFundingCoordinator,
        rheaMonitoringEnabled: Boolean(rheaSwapTransactionMonitor)
      })
  })

  const walletDAppConnection = backgroundDappRuntime.createWalletConnection()

  const currentDAppEvmNetworks = backgroundDappRuntime.createCurrentEvmNetworks()

  const dappExecutionModeTransitionCoordinator =
    backgroundDappRuntime.createExecutionModeTransition()

  const dispatchDAppChainRequest = backgroundDappRuntime.createChainRouter()

  backgroundPortfolioRuntime.initializeTokenDiscovery()

  backgroundNetworkRuntime.registerTransferControllers()

  const evmSigningConformanceClient = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
    ? new EvmMultichainSigningClient({ credentials: credentialSession })
    : null

  const readAutoLockDuration = async () => {
    const settings = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return resolvePersistedAutoLockMs(
      settings[SETTINGS_STORAGE_KEY],
      WALLET_CONFIG.SECURITY.AUTO_LOCK.DEFAULT_MS,
      WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS.map(option => option.value)
    )
  }

  const {
    captureAccountSwitchCompletion,
    handleAddWalletAccount,
    handleInspectNextZcashAccountHistory,
    handleResyncZcashWallet,
    invalidateRecoveryScope,
    prepareWalletCoreForTx,
    withSelectedZcashAccountOperation,
    withZcashAccountOperation
  } = backgroundWalletRuntime.createAccountOperations()

  const { promptUnlock, performWalletUnlock } = backgroundWalletRuntime.createUnlockHandlers()
  const walletSessionLifecycle = backgroundWalletRuntime.createSessionLifecycle(
    performWalletUnlock,
    () => walletCleanupCoordinator.resumePendingCleanup()
  )

  const {
    finishReimportedAccountSwitch,
    handleAccountSwitchedMessage,
    handleImportPrivateKeyWallet,
    handleSwitchWalletAccount
  } = backgroundWalletRuntime.createAccountSwitch()

  const backgroundAutoLock = backgroundWalletRuntime.createAutoLock()

  if (__EXTENSION_UPDATES_ENABLED__) {
    initializeExtensionUpdates()
  }

  logger.configureDiagnostics(appendDiagnosticLog)

  backgroundStartupRuntime.configureLedgerSigning()

  registerLedgerSigningTabLifecycle()

  registerKeystoneEvmSigningTabLifecycle()

  logger.info(
    `Background service worker started version=${__APP_VERSION__} build=${__BUILD_TIME__}`
  )

  const trustedStorageAccessReady = backgroundStartupRuntime.restrictStorageAccess()

  const LEGACY_EXTENSION_PERMISSIONS = [
    'clipboardRead',
    'windows',
    'tabs',
    'history',
    'webNavigation'
  ] as const

  backgroundStartupRuntime.removeObsoletePermissions()

  backgroundStartupRuntime.restoreDisplayMode()

  const multichainStartupReady = backgroundStartupRuntime.startMultichain()

  const crossChainMonitors = backgroundStartupRuntime.createCrossChainMonitors()

  const backgroundNetworkServicesReady = backgroundStartupRuntime.startNetworkServices()

  initializeWalletBalanceSync()

  backgroundStartupRuntime.initializeWasmStartupState()

  // ============================================
  // Extension Event Listeners
  // ============================================

  registerEvmDAppSendQueueNotification()

  register.onNotificationClicked(backgroundEvents.onNotificationClicked())

  void multichainStartupReady.then(() => activityNotifications.initialize()).catch(() => {})

  register.onInstalled(backgroundEvents.onInstalled())

  register.onStartup(backgroundEvents.onStartup())

  register.onForegroundConnect(backgroundEvents.onForegroundConnect())

  register.onPortConnect(backgroundEvents.onPortConnect())

  void trustedStorageAccessReady.then(() => initializeAnalyticsReporting()).catch(() => {})

  register.onAlarm(backgroundEvents.onAlarm())

  register.onStorageChanged(backgroundEvents.onStorageChanged())

  backgroundStartupRuntime.reconcileCredentialSession()

  const walletCleanupCoordinator = backgroundWalletRuntime.createWalletCleanup()

  backgroundPrivacyRuntime.initializeZeroIndexerUpdateQueue()

  const nymRoutingSettings = backgroundPrivacyRuntime.createRoutingSettings()

  const prewarmNymTunnelForOpenWallet = backgroundPrivacyRuntime.createNymPrewarm()

  const zcashTransactionAccountRuntime = backgroundZcashTransactionRuntime.createAccountRuntime()

  const swapMessages = createSwapServiceMessageHandlers({
    rheaSwapService,
    rheaSwapEvmSignatureCoordinator,
    getSolanaCoordinator: () => multichainRuntime.rheaSwapSolanaCoordinator,
    getNearCoordinator: () => multichainRuntime.rheaSwapNearCoordinator,
    requireCurrentPrivateSwapQuote,
    combinedEvmSwap,
    getEvmTransferRouter: swapShieldRuntime.getEvmRouter,
    runActiveOperation: swapShieldRuntime.accounts.runActiveOperation,
    mapEvmWalletRuntimeError: swapShieldRuntime.mapEvmWalletRuntimeError,
    readAccountCatalog: swapShieldRuntime.readAccountCatalog,
    getConfidentialFundingCoordinator: () => multichainRuntime.confidentialFundingCoordinator,
    runtimeNetworkReady,
    multichainStartupReady,
    getMultichainRuntimeReady: () => multichainRuntime.ready,
    refreshNearIntentsProtocolAssets: refreshIntentsProtocolAssets,
    getNearIntentsProtocolCatalogKey: () => intentsProtocolCatalogKey,
    rheaSwapTransactionMonitor
  })

  const parsedExtensionMessages = [
    activityHandlers,
    createPortfolioHandlers(
      balanceStore,
      () => multichainRuntime.evmPortfolioConformanceCoordinator
    ),
    createSolanaTransferHandlers(() => multichainRuntime.solanaTransferController),
    createNearTransferHandlers(() => multichainRuntime.nearTransferController),
    createBitcoinTransferHandlers(() => multichainRuntime.bitcoinTransferController),
    createEvmTransferHandlers({
      getRouter: () => multichainRuntime.evmTransferRouter,
      readCatalog: () => multichainRuntime.accountNetworksCoordinator.readCatalog()
    }),
    swapMessages.trusted,
    createNearAccountHandlers(synchronizeCurrentSoftwareWalletNetworkMetadata),
    createShieldMessageHandlers({
      getService: () => multichainRuntime.shieldService,
      getCoordinator: () => multichainRuntime.confidentialFundingCoordinator,
      refreshNearIntentsProtocolAssets: refreshIntentsProtocolAssets,
      accountContextTransition: swapShieldRuntime.accounts
    }),
    createWalletSyncHandlers({
      multichainRuntime,
      recordUncertainBroadcast,
      rheaSwapTransactionMonitor,
      withZcashAccountOperation,
      zcashTransactionAccountRuntime
    }),
    createDisplayModeHandlers(),
    diagnosticLogHandlers,
    analyticsHandlers,
    createWalletSessionHandlers({
      backgroundAutoLock,
      silentInitializeWasm,
      walletSessionLifecycle
    }),
    createNetworkSettingsHandlers({
      applyChainEndpointSettings,
      chainEndpointSettingsCoordinator,
      multichainRuntime,
      getNetworkRestartRequired: () => networkRestartRequired,
      switchGlobalNetworkMode
    }),
    createPrivacySettingsHandlers({
      applyLatestZeroIndexerRuntime,
      enqueueZeroIndexerUpdate,
      getNymPrewarmOrigins,
      nymRoutingSettings
    }),
    createTransactionRecordHandlers({
      chainEndpointSettingsCoordinator,
      crossChainMonitors,
      getZcashAccountScopes,
      multichainRuntime,
      multichainStartupReady,
      getNetworkRestartRequired: () => networkRestartRequired,
      walletSessionLifecycle
    }),
    createWalletAssetHandlers({
      assetPriceStore,
      balanceStore,
      getIntentsProtocolAssetIds: () => intentsProtocolAssetIds,
      multichainRuntime,
      readTokenDisplayPolicy,
      refreshAssetPrices,
      refreshMultichainRuntimeForUserAssets,
      runtimeNetworkReady
    }),
    createWalletAccountHandlers({
      balanceStore,
      bitcoinFeatureRuntimePolicy,
      chainEndpointSettingsCoordinator,
      handleAccountSwitched,
      handleAccountSwitchedMessage,
      handleAddWalletAccount,
      handleInspectNextZcashAccountHistory,
      handleSwitchWalletAccount,
      handleWalletCreated,
      multichainRuntime,
      walletCleanupCoordinator
    }),
    createEvmConfirmationEstimateHandlers({ evmFeatureRuntimePolicy }),
    createWalletCredentialHandlers({
      assertViewingKeyExportAvailable,
      finishReimportedAccountSwitch,
      handleImportPrivateKeyWallet,
      handleSwitchWalletAccount,
      resolveEnabledPrivateKeyChainFamily,
      resolveEnabledPrivateKeyExportChainId,
      synchronizeCurrentSoftwareWalletNetworkMetadata,
      walletSessionLifecycle
    }),
    createDappConnectionHandlers({
      currentDAppEvmNetworks,
      dappExecutionModeTransitionCoordinator,
      multichainRuntime,
      requireActiveDAppExecutionModeScope,
      walletDAppConnection,
      walletSessionLifecycle
    }),
    createZcashWalletHandlers({
      assertCurrentZcashNetworkEnabled,
      handleResyncZcashWallet,
      prepareWalletCoreForTx,
      walletSessionLifecycle,
      withSelectedZcashAccountOperation,
      withZcashAccountOperation
    }),
    createHardwareProvisioningHandlers({ walletSessionLifecycle }),
    createApprovalReviewHandlers(),
    createPcztSigningHandlers({
      assertHardwareDAppBinding,
      ensurePendingHardwareTransactionRecord,
      multichainRuntime,
      recordUncertainBroadcast,
      walletSessionLifecycle,
      zcashTransactionAccountRuntime
    })
  ]

  const handlerValidatedExtensionMessages = [
    createZcashVotingHandlers({ multichainRuntime, prepareWalletCoreForTx }),
    swapMessages.session,
    intentsProgressHandlers,
    createNymPrivateFetchHandlers(),
    createWorkerHandlers({
      MULTICHAIN_WORKER_RPC_METHODS,
      evmSigningConformanceClient,
      getZcashAccountScopes,
      multichainRuntime,
      multichainStartupReady,
      rheaSwapTransactionMonitor
    })
  ]

  const handleRuntimeMessage = createMessageDispatcher({
    parsedExtensionMessages,
    handlerValidatedExtensionMessages,
    ledgerSigningMessages: createLedgerSigningHandlers({ multichainRuntime }),
    dappProviderMessages: createDappRequestHandlers({
      areNearOperationsEnabled,
      areSolanaOperationsEnabled,
      assertViewingKeyExportAvailable,
      bitcoinFeatureRuntimePolicy,
      dispatchDAppChainRequest,
      ensureDAppHandlerReady,
      evmFeatureRuntimePolicy,
      multichainRuntime,
      multichainStartupReady,
      notifyEvmSiteChainChanged,
      promptUnlock,
      trustedStorageAccessReady
    }),
    isRestarting: () => networkRestartRequired,
    prewarmNym: prewarmNymTunnelForOpenWallet
  })

  const onMessage = createMessageListener({
    handleRuntimeMessage,
    isRuntimeReady: () => isRuntimeNetworkInitialized() && multichainRuntime.key !== '',
    waitUntilReady: () => Promise.all([backgroundNetworkServicesReady, multichainRuntime.ready]),
    isSigningInterrupted: () =>
      networkRestartRequired || walletSessionLifecycle.isLockCleanupPending,
    getExtensionId: () => chrome.runtime.id,
    areExtensionUpdatesEnabled: () => __EXTENSION_UPDATES_ENABLED__,
    hasActiveWalletSet: () => credentialLifecycle.hasActiveWalletSet(),
    sendLedgerSwapApprovalSigned: message => chrome.runtime.sendMessage(message),
    reportInitializationFailure: error =>
      console.warn('[Background] Runtime message rejected during initialization:', error)
  })

  register.onMessage(onMessage)
  register.onSuspend?.(cancelNearAccessKeyWork)
  void resumeNearAccountCreation()
  void resumeNearAccessKeyWork()
}

export function createBackground(register: BackgroundEventRegistrars) {
  return {
    start() {
      startBackground(register)
    }
  }
}
