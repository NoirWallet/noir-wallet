import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { createProtocolAssetCatalog as createCatalog } from '@/background/price/protocol-asset-catalog'
import { createSwapShieldRuntime } from '@/background/swap/swap-shield-runtime'
import {
  backgroundSwapTokenCatalog,
  COMBINED_EVM_SWAP_ALARM,
  prewarmBackgroundRheaSwapCatalog,
  SWAP_CATALOG_REFRESH_ALARM
} from '@/services/swap/dispatch'
import { createBackgroundSwapService, type BackgroundSwapService } from '@/services/swap/runtime'
import { createRheaSwapOperations } from '@/services/swap/operations'
import { createSwapApprovalContinuationActions } from '@/services/swap/continuation/approval-continuation-actions'
import {
  ChromeConfidentialFundingStore,
  CONFIDENTIAL_FUNDING_MONITOR_ALARM
} from '@/services/shield/dispatch'
import { createSwapMessageHandlers } from '@/background/swap/messages'
import { transactionMonitor } from '@/background/swap/transaction-monitor'
import { createShieldMessageHandlers } from '@/background/shield/messages'
import { createApproval } from '@/background/swap/handlers/approval'
import { createCrossChainMonitorRuntime } from '@/background/swap/cross-chain-monitor-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getZcashAccountScopes } from '@/background/network/zcash/zcash-account-scopes'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy
} from '@/background/network/shared/chain-feature-runtime'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'
import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'

export function createBackgroundSwapRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  const catalog = createCatalog({
    get balanceStore() {
      return context.balanceStore
    },
    areNearOperationsEnabled,
    areSolanaOperationsEnabled,
    bitcoinFeatureRuntimePolicy,
    evmFeatureRuntimePolicy,
    get multichainRuntime() {
      return context.multichainRuntime
    },
    refreshAssetPrices: assetId => peers().portfolio.refreshAssetPrices(assetId),
    refreshDetectedEvmAssetsForActiveAccount: (scope, force) =>
      peers().portfolio.refreshDetectedEvmAssetsForActiveAccount(scope, force)
  })
  let swapShieldRuntime!: SwapShieldRuntime
  let swapService!: BackgroundSwapService
  let confidentialFundingStore!: ChromeConfidentialFundingStore
  let crossChainMonitors!: ReturnType<typeof createCrossChainMonitorRuntime>

  async function readDirectoryNearPrivateExecutionAddress(
    keyDomainId: string,
    accountId: string,
    chainId: string
  ): Promise<string | null> {
    try {
      const accounts = await context.multichainRuntime.accountNetworksCoordinator.readCatalog({
        deriveMissingAddresses: true
      })
      const address = accounts?.accounts
        .find(item => item.walletId === keyDomainId && item.accountId === accountId)
        ?.networks.find(network => network.chainId === chainId)?.privateExecutionAddress
      return typeof address === 'string' && /^[0-9a-f]{64}$/.test(address) ? address : null
    } catch {
      return null
    }
  }

  async function resolvePrivateWithdrawRefundAddress(scope: {
    readonly walletId: string
    readonly accountId: string
  }) {
    if (!context.multichainRuntime.confidentialFundingCoordinator)
      throw new Error('Shield refund account is unavailable')
    return context.multichainRuntime.confidentialFundingCoordinator.resolveShieldAccountAddress({
      keyDomainId: scope.walletId,
      accountId: scope.accountId
    })
  }

  function createServices() {
    swapShieldRuntime = createSwapShieldRuntime(() => context.multichainRuntime)
    swapService = createBackgroundSwapService({
      readActiveWalletScope: () => peers().wallet.readActiveWalletScope(),
      networkRestartRequired: () => context.restart.isRequired(),
      walletLockCleanupPending: () => context.walletSessionLifecycle.isLockCleanupPending,
      readAccountCatalog: swapShieldRuntime.readAccountCatalog,
      resolvePrivateWithdrawRefundAddress,
      runtime: swapShieldRuntime,
      balanceStore: context.balanceStore,
      getZcashAccountScopes: getZcashAccountScopes,
      revealSettledSwapDestinationAsset: catalog.revealSettledSwapDestinationAsset
    })
    confidentialFundingStore = new ChromeConfidentialFundingStore()
    return { swapShieldRuntime, confidentialFundingStore, ...swapService }
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    const shared = {
      requireCurrentPrivateSwapQuote: swapService.requireCurrentPrivateSwapQuote,
      runActiveOperation: swapShieldRuntime.accounts.runActiveOperation,
      readAccountCatalog: swapShieldRuntime.readAccountCatalog
    }
    const swapMessages = createSwapMessageHandlers({
      rhea: createRheaSwapOperations({
        rheaSwapService: swapService.rheaSwapService,
        rheaSwapEvmSignatureCoordinator: swapService.rheaSwapEvmSignatureCoordinator,
        getSolanaCoordinator: () => context.multichainRuntime.rheaSwapSolanaCoordinator,
        getNearCoordinator: () => context.multichainRuntime.rheaSwapNearCoordinator,
        getConfidentialFundingCoordinator: () =>
          context.multichainRuntime.confidentialFundingCoordinator,
        runtimeNetworkReady: context.runtimeNetworkReady,
        ...shared
      }),
      continuation: createSwapApprovalContinuationActions({
        getEvmTransferRouter: swapShieldRuntime.getEvmRouter,
        rheaSwapService: swapService.rheaSwapService,
        ...shared
      }),
      combinedEvmSwap: swapService.combinedEvmSwap,
      multichainStartupReady: context.multichainStartupReady,
      getMultichainRuntimeReady: () => context.multichainRuntime.ready,
      mapEvmWalletRuntimeError: swapShieldRuntime.mapEvmWalletRuntimeError,
      refreshNearIntentsProtocolAssets: catalog.refreshIntentsProtocolAssets,
      getNearIntentsProtocolCatalogKey: () => catalog.readSnapshot().key,
      rheaSwapTransactionMonitor: swapService.rheaSwapTransactionMonitor,
      intentsProgress: transactionMonitor
    })
    return {
      parsed: [
        publishRuntimeHandlers(swapMessages.trusted),
        publishRuntimeHandlers(createApproval()),
        publishRuntimeHandlers(
          createShieldMessageHandlers({
            getRuntime: () => context.multichainRuntime.shieldRuntime,
            getCoordinator: () => context.multichainRuntime.confidentialFundingCoordinator,
            refreshNearIntentsProtocolAssets: catalog.refreshIntentsProtocolAssets,
            accountContextTransition: swapShieldRuntime.accounts
          })
        )
      ],
      handlerValidated: [publishRuntimeHandlers(swapMessages.session)]
    }
  }

  function createCrossChainMonitors() {
    crossChainMonitors = createCrossChainMonitorRuntime({
      rhea: swapService.rheaSwapTransactionMonitor,
      nearIntents: () => context.multichainRuntime.nearIntentsTransactionMonitor,
      initSolana: () => context.multichainRuntime.solanaTransactionMonitor?.init(),
      initNear: () => context.multichainRuntime.nearTransactionMonitor?.init(),
      refreshProtocolAssets: catalog.refreshIntentsProtocolAssets,
      signedRecoveries: [
        {
          name: 'EVM',
          recover: () =>
            swapService.rheaSwapEvmSignatureCoordinator?.recoverSigned() ?? Promise.resolve(0)
        },
        {
          name: 'Solana',
          recover: () =>
            context.multichainRuntime.rheaSwapSolanaCoordinator?.recoverSigned() ??
            Promise.resolve(0)
        },
        {
          name: 'NEAR',
          recover: () =>
            context.multichainRuntime.rheaSwapNearCoordinator?.recoverSigned() ?? Promise.resolve(0)
        }
      ]
    })
  }

  function prepareStartupCaches() {
    void backgroundSwapTokenCatalog.prepareCacheStorage().catch(() => {})
  }

  function prewarmStartupCatalogs() {
    if (DEFAULT_NETWORK === 'mainnet' && swapService.rheaSwapService) {
      void prewarmBackgroundRheaSwapCatalog(catalog.getStartupSwapChainIds()).catch(error => {
        console.warn(
          '[RHEA Swap] Token catalog prewarm failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
      })
    }
    if (DEFAULT_NETWORK === 'mainnet') {
      void backgroundSwapTokenCatalog.refresh().catch(error => {
        console.warn(
          '[Intents assets] Startup token catalog prewarm failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
      })
    }
  }

  function initialize() {
    createServices()
    createCrossChainMonitors()
    context.resolveNetworkServicesReady(
      context.multichainStartupReady
        .then(() => crossChainMonitors.init())
        .catch(error => {
          console.warn('[Background] Network runtime initialization failed:', error)
          throw error
        })
    )
  }

  function handleEarlyAlarm(name: string): boolean {
    if (name !== COMBINED_EVM_SWAP_ALARM) return false
    void context.multichainStartupReady
      .then(() => swapService.combinedEvmSwap.poll())
      .catch(() => {})
    return true
  }

  function handleAlarm(name: string): boolean {
    if (name === SWAP_CATALOG_REFRESH_ALARM) {
      if (DEFAULT_NETWORK === 'mainnet') {
        void backgroundSwapTokenCatalog.refresh().catch(() => {})
        void catalog.refreshIntentsProtocolAssets().catch(() => {})
      } else {
        void chrome.alarms.clear(SWAP_CATALOG_REFRESH_ALARM)
      }
      return true
    }
    if (crossChainMonitors.handleAlarm(name)) return true
    if (name === CONFIDENTIAL_FUNDING_MONITOR_ALARM) {
      context.multichainRuntime.confidentialFundingCoordinator?.resumeAll().catch(error => {
        console.warn('[Confidential Funding Monitor] Poll failed:', error)
      })
      return true
    }
    return false
  }

  return {
    readSnapshot: catalog.readSnapshot,
    readDirectoryNearPrivateExecutionAddress,
    refreshMultichainRuntimeForUserAssets: catalog.refreshMultichainRuntimeForUserAssets,
    refreshIntentsProtocolAssets: catalog.refreshIntentsProtocolAssets,
    prepareStartupCaches,
    prewarmStartupCatalogs,
    initialize,
    handleEarlyAlarm,
    handleAlarm,
    createMessageHandlers,
    get confidentialFundingStore() {
      return confidentialFundingStore
    },
    get rheaSwapService() {
      return swapService.rheaSwapService
    },
    get rheaSwapEvmSignatureCoordinator() {
      return swapService.rheaSwapEvmSignatureCoordinator
    },
    get rheaSwapTransactionMonitor() {
      return swapService.rheaSwapTransactionMonitor
    },
    get combinedEvmSwap() {
      return swapService.combinedEvmSwap
    },
    get requireCurrentPrivateSwapQuote() {
      return swapService.requireCurrentPrivateSwapQuote
    },
    get swapShieldRuntime() {
      return swapShieldRuntime
    },
    get crossChainMonitors() {
      return crossChainMonitors
    }
  }
}
