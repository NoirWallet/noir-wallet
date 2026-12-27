import { createBackgroundPortfolioCoordinator } from '../portfolio/portfolio'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { backgroundState } from './runtime-state'
import { backgroundServices } from './services'
import { backgroundOperations } from './operations'
import {
  accountNetworksPeaDerivation,
  chainEndpointSettingsCoordinator,
  confidentialFundingStore,
  networkSwitchBitcoinDerivation,
  tokenDiscoveryRefreshes
} from './context'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy
} from './feature-flags'
import { promptUnlock } from '../dapp/dapp-entry'
import {
  dispatchDAppChainRequest,
  handleEvmDAppNetworkRequest,
  notifyEvmSiteChainChanged
} from '../dapp/dapp-network'
import { taskZcashFundingPort } from '../chains/zcash/background-zcash-tx'
import {
  readDirectoryNearPrivateExecutionAddress,
  requireCurrentPrivateSwapQuote
} from '../swap/swap-runtime'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { dappHandler } from '../dapp/dapp-handler'
import { dappManager } from '@/core/dapp/dapp-manager'
import { accountContextTransition } from '../account/account-context-transition'
import {
  getChainEndpointRuntimeKey,
  getActiveChainEndpointSettings,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import { getZcashChainId } from '@/core/chains/registry'
import { waitForHydration, rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { syncScheduler } from '../sync/sync-scheduler'
import {
  createBackgroundUserEvmAssetRuntime,
  backgroundTokenTradability
} from '../portfolio/user-evm-assets'
import { ChromeDetectedNearAssetCatalogRepository } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import { createBackgroundActivityCoordinator } from '../activity/activity'
import { zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import {
  discoverZcashTransparentReceipts,
  refreshZcashReceiveConfirmations
} from '../chains/zcash/zcash-receive-confirmations'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import { createBackgroundAdditionalReceiveTargetsCoordinator } from '../account/receive-targets'
import { createBackgroundAccountNetworksCoordinator } from '../account/account-networks'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability
} from '../chains/evm/evm-transfer'
import {
  attachShieldFundingRuntime,
  createBackgroundShieldFundingRuntime
} from '../dapp/shield/shield-runtime'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from '../chains/bitcoin/bitcoin-transfer'
import { createBackgroundSolanaTransferController } from '../chains/solana/solana-transfer'
import { createRheaSwapActions } from '../swap/rhea/rhea-swap-actions'
import { createBackgroundNativeTransactionMonitor } from '../chains/native/native-transaction-monitor'
import { createBackgroundNearTransferController } from '../chains/near/near-transfer'
import { createBackgroundEvmDAppHandler } from '../dapp/evm/evm-dapp'
import { EvmDAppOriginRuntime } from '../dapp/evm/evm-dapp-origin-runtime'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { createBackgroundBitcoinDAppHandler } from '../dapp/bitcoin/bitcoin-dapp'
import { createBackgroundSolanaDAppHandler } from '../dapp/solana/solana-dapp'
import { createBackgroundWorkbenchDAppHandler } from '../dapp/workbench/workbench-dapp'
import { taskFeaturesEnabled } from '@/services/task/task-features'
import { createBackgroundTaskFundingLoopService } from '../task/task-funding'
import { createBackgroundNearDAppHandler } from '../dapp/near/near-dapp'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { BackgroundMultichainSessionDAppHandler } from '../dapp/multichain-session-dapp-handler'
import { openNetworkManager, openTokenManager } from '../surface/wallet-surface'
import {
  applyTokenDisplayPolicy,
  type TokenDisplayPolicy,
  type PortfolioScope
} from '@/core/portfolio'
import { readFirstPartyDAppSessionSnapshot } from '../dapp/first-party-dapp-session'
import { initializeEvmSiteNetworks } from '../dapp/wallet-dapp-evm-networks'
import { BackgroundEvmTransactionMonitor } from '../chains/evm/evm-transaction-monitor'
import { BackgroundBitcoinTransactionMonitor } from '../chains/bitcoin/bitcoin-transaction-monitor'
import { createBackgroundEvmPortfolioCoordinator } from '../portfolio/evm-portfolio'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'
import { resolveConfiguredBitcoinRpcUrl } from '../settings/chain-endpoint-settings'
import {
  BackgroundNearIntentsTransactionMonitor,
  NEAR_INTENTS_TRANSACTION_MONITOR_ALARM
} from '../swap/near-intents-transaction-monitor'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  isRheaSwapWalletAssetToken,
  type RheaSwapToken
} from '@/services/swap/rhea/rhea-swap-model'
import {
  getCachedBackgroundRheaSwapTokens,
  readBackgroundRheaSwapCatalog
} from '../swap/rhea/rhea-swap'
import {
  createIntentsWalletAssetCatalog,
  resolveIntentsWalletAsset
} from '@/services/tokens/intents-wallet-assets'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { resolveManagedIntentsAssets } from '@/services/tokens/intents-managed-assets'
import { MAINNET_STARTER_PORTFOLIO_ASSET_IDS } from '@/core/chains/registry/product-chain-definitions'
import type { AdditionalReceiveTargetsSnapshot } from '../account/receive-targets'
import type { EvmTokenReceipt } from '@/services/tokens/detected-evm-asset-coordinator'
import { credentialSession } from '../wallet/credential-session'
import type { ChainAccount } from '@/core/accounts/domain'
import { transactionMonitor } from '../transactions/transaction-monitor'

export function refreshAssetPrices(assetId?: string) {
  return backgroundServices.assetPriceStore.then(store => store.refresh(assetId))
}
export function applyChainEndpointSettings(
  settings: unknown,
  expectedSettings?: unknown
): Promise<ChainEndpointSettings> {
  return updateChainEndpointSettings(() =>
    chainEndpointSettingsCoordinator.apply(settings, expectedSettings)
  )
}

export function updateChainEndpointSettings(
  update: () => Promise<ChainEndpointSettings>
): Promise<ChainEndpointSettings> {
  const previousReadiness = backgroundState.multichainRuntimeReady
  let reconfiguring = false
  const operation = previousReadiness
    .catch(() => {})
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        const previous = await chainEndpointSettingsCoordinator.read()
        const siteChains = new Map<string, string>()
        for (const connection of await dappManager.getAllConnections()) {
          const state = await dappManager.getEvmNetworkState(connection.origin)
          if (state) siteChains.set(connection.origin, state.activeChainId)
        }
        const result = await update()
        reconfiguring = true
        await reloadMultichainRuntime(result)
        await Promise.all(
          [...siteChains].map(([origin, chainId]) => notifyEvmSiteChainChanged(origin, chainId))
        )
        const previousZcashRpc = previous.overrides.find(
          override => override.chainId === getZcashChainId(DEFAULT_NETWORK)
        )?.rpc?.url
        const nextZcashRpc = result.overrides.find(
          override => override.chainId === getZcashChainId(DEFAULT_NETWORK)
        )?.rpc?.url
        if (previousZcashRpc !== nextZcashRpc) {
          await waitForHydration()
          await backgroundZcashWalletRuntime.applyRpcEndpointChange()
          syncScheduler.onRequestSync()
        }
        return result
      })
    )
  // Validation and concurrent-edit rejections leave the existing runtime ready.
  backgroundState.multichainRuntimeReady = operation.then(
    () => undefined,
    error => {
      if (reconfiguring) throw error
      return previousReadiness
    }
  )
  void backgroundState.multichainRuntimeReady.catch(() => {})
  return operation
}

export async function reloadMultichainRuntime(
  settings: ChainEndpointSettings,
  force = false,
  cancelAwaitingApprovals = true
): Promise<void> {
  const solanaOperationsEnabled = areSolanaOperationsEnabled()
  const nearOperationsEnabled = areNearOperationsEnabled()
  const nextKey = getChainEndpointRuntimeKey(settings)
  if (!force && nextKey === backgroundState.multichainRuntimeKey) return
  const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
  const activeEvm = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
  const previousEvmChainId = backgroundState.evmDAppHandler?.getCaip2ChainId()
  await initializeEvmSiteNetworks(
    dappManager,
    previousEvmChainId && catalog.some(network => network.chainId === previousEvmChainId)
      ? previousEvmChainId
      : activeEvm.chainId
  )
  const isRuntimeReconfiguration = backgroundState.multichainRuntimeKey !== ''
  const endpointRuntimeChanged =
    isRuntimeReconfiguration && nextKey !== backgroundState.multichainRuntimeKey
  const shouldCancelAwaitingApprovals = isRuntimeReconfiguration && cancelAwaitingApprovals
  if (endpointRuntimeChanged || shouldCancelAwaitingApprovals) {
    backgroundState.currentDAppEvmRuntimeGeneration = crypto.randomUUID()
    backgroundState.evmDAppHandler?.deactivate()
    backgroundState.evmDAppOrigins?.deactivate()
  }
  const customEvmNetworks = catalog.filter(network => network.source === 'custom')
  const priceStore = await backgroundServices.assetPriceStore
  const userAssets = await createBackgroundUserEvmAssetRuntime(
    DEFAULT_NETWORK,
    catalog,
    customEvmNetworks,
    priceStore,
    refreshIntentsProtocolAssets
  )
  backgroundState.userEvmAssetCoordinator = userAssets.coordinator
  backgroundState.detectedEvmAssetCoordinator = userAssets.detectedCoordinator
  backgroundState.tokenVisibility = userAssets.visibility
  backgroundState.userEvmAssetRecords = userAssets.records
  backgroundState.detectedEvmAssetRecords = userAssets.detectedRecords
  if (userAssets.catalogStatus === 'error') {
    console.warn(
      '[User EVM Assets] Stored catalog failed validation; built-in assets remain active'
    )
  }
  const bitcoinRpcUrl = resolveConfiguredBitcoinRpcUrl(settings)

  if (shouldCancelAwaitingApprovals) {
    await backgroundState.swapActions?.invalidate()
    await backgroundState.evmTransferRouter?.cancelAllAwaitingApprovals()
    await backgroundState.solanaTransferController?.cancelAllAwaitingApprovals()
    await backgroundState.nearTransferController?.cancelAllAwaitingApprovals()
  }
  await reloadBackgroundBitcoinRuntime(bitcoinRpcUrl, shouldCancelAwaitingApprovals)

  backgroundState.evmTransactionMonitor = evmFeatureRuntimePolicy.transactionRecoveryEnabled
    ? new BackgroundEvmTransactionMonitor(catalog)
    : null
  backgroundState.bitcoinTransactionMonitor = bitcoinFeatureRuntimePolicy.transactionRecoveryEnabled
    ? new BackgroundBitcoinTransactionMonitor(bitcoinRpcUrl)
    : null
  backgroundState.evmPortfolioConformanceCoordinator = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
    ? createBackgroundEvmPortfolioCoordinator(activeEvm)
    : null
  const knownAssetIds = new Set(
    [
      ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
      ...userAssets.definitions,
      ...backgroundState.intentsProtocolAssets
    ].map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference.replace(/_/g, '%5F')}`)
  )
  const detectedNearAssets = nearOperationsEnabled
    ? await new ChromeDetectedNearAssetCatalogRepository(DEFAULT_NETWORK)
        .list()
        .then(records =>
          records.flatMap(record =>
            knownAssetIds.has(record.assetId)
              ? []
              : [
                  Object.freeze({
                    chainId: record.chainId,
                    namespace: 'nep141' as const,
                    reference: record.contractId,
                    kind: 'token' as const,
                    metadata: record.metadata,
                    source: 'discovered' as const,
                    verification: 'unverified' as const
                  })
                ]
          )
        )
        .catch(() => [])
    : []
  backgroundServices.balanceStore.configure((enrich, schedule) =>
    createBackgroundPortfolioCoordinator(
      catalog,
      customEvmNetworks,
      userAssets.definitions,
      backgroundState.intentsProtocolAssets,
      settings,
      {
        detectedAssets: detectedNearAssets,
        resolvePrivateExecutionAddress: (chainAccount: ChainAccount) =>
          readDirectoryNearPrivateExecutionAddress(
            chainAccount.scope.keyDomainId,
            chainAccount.scope.accountId,
            chainAccount.scope.chainId
          )
      },
      enrich,
      schedule
    )
  )
  backgroundState.activityCoordinator = createBackgroundActivityCoordinator(
    scope => zcashTxMonitor.loadLocalReceiptContext(scope),
    bitcoinRpcUrl,
    settings,
    (scope, chainId, mode) =>
      backgroundServices.activityNotifications.historyRead(
        { ...scope, network: DEFAULT_NETWORK },
        chainId,
        mode
      ),
    async scope => {
      await rehydrateWalletStore()
      const network = DEFAULT_NETWORK
      const zcashChainId = getZcashChainId(network)
      const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
      if (!account || !isAccountChainEnabled(account, network, 'zcash', zcashChainId)) return
      const [discovery] = await Promise.allSettled([
        discoverZcashTransparentReceipts(network, scope.keyDomainId, account),
        refreshZcashReceiveConfirmations(network, scope.keyDomainId, scope.accountId)
      ])
      if (discovery.status === 'fulfilled' && discovery.value) {
        backgroundServices.activityNotifications.historyRead({ ...scope, network }, zcashChainId)
      }
    },
    () => {
      if (!backgroundState.networkRestartRequired) {
        void chrome.runtime.sendMessage({ type: 'TRANSACTION_STATUS_UPDATED' }).catch(() => {})
      }
    },
    (scope, chainId) =>
      readDirectoryNearPrivateExecutionAddress(scope.keyDomainId, scope.accountId, chainId),
    discoverIncomingEvmTokens
  )
  backgroundState.additionalReceiveTargetsCoordinator =
    createBackgroundAdditionalReceiveTargetsCoordinator(customEvmNetworks, () =>
      backgroundServices.balanceStore.readBitcoinAddressBalances()
    )
  backgroundState.accountNetworksCoordinator = createBackgroundAccountNetworksCoordinator(
    customEvmNetworks,
    networkSwitchBitcoinDerivation,
    accountNetworksPeaDerivation,
    scope => {
      if (scope.chainId !== getZcashChainId(DEFAULT_NETWORK)) return null
      return (
        useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
          ?.networkAddresses?.[DEFAULT_NETWORK]?.shielded || null
      )
    }
  )
  const evmTransferRuntime =
    evmFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundEvmTransferCapability(activeEvm)
      ? createBackgroundEvmTransferRuntime(
          catalog,
          activeEvm,
          userAssets.definitions,
          requireCurrentPrivateSwapQuote,
          async graph => {
            if (!graph.root.intent?.shield) return
            const coordinator = backgroundState.confidentialFundingCoordinator
            if (!coordinator) throw new Error('Shield funding is unavailable')
            await coordinator.assertSpeedUpAllowed(graph)
          }
        )
      : null
  backgroundState.evmTransferController = evmTransferRuntime?.activeController ?? null
  backgroundState.evmTransferRouter = evmTransferRuntime?.router ?? null
  backgroundState.confidentialFundingCoordinator = evmFeatureRuntimePolicy.newOperationsEnabled
    ? createBackgroundShieldFundingRuntime({
        evmNetworks: catalog,
        customEvmNetworks,
        userEvmAssets: userAssets.definitions,
        protocolAssets: backgroundState.intentsProtocolAssets,
        protocolTokens: backgroundState.intentsFullCatalogTokens,
        endpointSettings: settings,
        store: confidentialFundingStore,
        zcashReceivers: backgroundZcashWalletRuntime,
        balanceStore: backgroundServices.balanceStore,
        readActiveAccount: () => backgroundState.accountNetworksCoordinator.readActiveAccount(),
        readCatalog: () =>
          backgroundState.accountNetworksCoordinator.readCatalog({ deriveMissingAddresses: false })
      })
    : null
  attachShieldFundingRuntime(backgroundState.confidentialFundingCoordinator, {
    transactionMonitor,
    resumeRecovery: !isRuntimeReconfiguration
  })
  backgroundState.bitcoinTransferController =
    bitcoinFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundBitcoinTransferCapability()
      ? createBackgroundBitcoinTransferController()
      : null
  backgroundState.solanaTransferController = solanaOperationsEnabled
    ? createBackgroundSolanaTransferController(backgroundState.intentsProtocolAssets, settings)
    : null
  backgroundState.swapActions = backgroundServices.rheaSwapSessions
    ? createRheaSwapActions(
        backgroundServices.rheaSwapSessions,
        settings,
        { solana: solanaOperationsEnabled, near: nearOperationsEnabled },
        async ({ scope: { keyDomainId, accountId }, chainIds }) => {
          await backgroundServices.balanceStore.invalidate(
            { network: DEFAULT_NETWORK, keyDomainId, accountId },
            chainIds
          )
        }
      )
    : null
  backgroundState.solanaTransactionMonitor = backgroundState.solanaTransferController
    ? createBackgroundNativeTransactionMonitor('solana', backgroundState.solanaTransferController)
    : null
  backgroundState.nearTransferController = nearOperationsEnabled
    ? createBackgroundNearTransferController(backgroundState.intentsProtocolAssets, settings)
    : null
  backgroundState.nearTransactionMonitor = backgroundState.nearTransferController
    ? createBackgroundNativeTransactionMonitor('near', backgroundState.nearTransferController)
    : null
  const nextEvmDAppHandler = createBackgroundEvmDAppHandler(
    backgroundState.evmTransferController,
    activeEvm,
    handleEvmDAppNetworkRequest,
    backgroundServices.rheaSwapSessions && backgroundState.swapActions
      ? {
          service: backgroundServices.rheaSwapSessions,
          signatureCoordinator: backgroundState.swapActions.order
        }
      : undefined
  )
  backgroundState.evmDAppHandler = nextEvmDAppHandler
  backgroundState.evmDAppOrigins = new EvmDAppOriginRuntime({
    readChainId: async origin =>
      (await dappManager.getEvmNetworkState(origin))?.activeChainId ?? activeEvm.chainId,
    readReconnectChainId: async origin => {
      const preferred = await dappManager.getEvmReconnectChainId(origin)
      if (!preferred || !catalog.some(network => network.chainId === preferred)) return undefined
      const active = await backgroundState.accountNetworksCoordinator.readActiveAccount()
      return active?.chainIds.includes(preferred) ? preferred : undefined
    },
    createHandler: chainId => {
      const network = catalog.find(item => item.chainId === chainId)
      if (!network)
        throw new Eip1193ProviderError(4902, 'The site network is no longer configured.')
      return createBackgroundEvmDAppHandler(
        evmTransferRuntime?.controllers.get(chainId) ?? null,
        network,
        handleEvmDAppNetworkRequest,
        backgroundServices.rheaSwapSessions && backgroundState.swapActions
          ? {
              service: backgroundServices.rheaSwapSessions,
              signatureCoordinator: backgroundState.swapActions.order
            }
          : undefined
      )
    }
  })
  backgroundState.bitcoinDAppHandler = createBackgroundBitcoinDAppHandler(
    backgroundState.bitcoinTransferController,
    bitcoinRpcUrl
  )
  backgroundState.solanaDAppHandler = solanaOperationsEnabled
    ? createBackgroundSolanaDAppHandler(settings)
    : null
  backgroundState.workbenchDAppHandler = taskFeaturesEnabled
    ? createBackgroundWorkbenchDAppHandler(
        settings,
        () => backgroundState.taskFundingLoopService,
        () => promptUnlock({ restoreZcashRuntime: false }),
        solanaOperationsEnabled
      )
    : null
  // Task funding moves Shield funds, which exist only on Mainnet.
  backgroundState.taskFundingLoopService =
    taskFeaturesEnabled && DEFAULT_NETWORK === 'mainnet'
      ? createBackgroundTaskFundingLoopService({
          endpointSettings: settings,
          getShield: () => backgroundState.confidentialFundingCoordinator,
          getProtocolTokens: () => backgroundState.intentsFullCatalogTokens,
          refreshProtocolAssets: refreshIntentsProtocolAssets,
          zcash: taskZcashFundingPort
        })
      : null
  if (!isRuntimeReconfiguration) {
    void backgroundState.taskFundingLoopService?.tick().catch(error => {
      console.warn(
        '[Task Funding] Startup recovery failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
    })
  }
  backgroundState.nearDAppHandler = nearOperationsEnabled
    ? createBackgroundNearDAppHandler(settings)
    : null
  const solanaScope = solanaOperationsEnabled
    ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    : undefined
  const nearScope = nearOperationsEnabled
    ? resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    : undefined
  backgroundState.multichainSessionDAppHandler = new BackgroundMultichainSessionDAppHandler({
    openNetworkManager,
    openTokenManager,
    readTokenList: async scope => {
      const model = await backgroundServices.balanceStore.readCachedActive()
      if (
        !model ||
        model.scope.keyDomainId !== scope.keyDomainId ||
        model.scope.accountId !== scope.accountId
      ) {
        throw new Error('Wallet account changed')
      }
      const visible = applyTokenDisplayPolicy(model, await readTokenDisplayPolicy())
      return visible.assets
        .filter(row => scope.chainIds.includes(row.asset.chainId))
        .map(row => ({
          assetId: row.asset.id,
          chainId: row.asset.chainId,
          contractAddress: row.asset.kind === 'native' ? null : row.asset.reference,
          symbol: row.metadata.symbol,
          decimals: row.metadata.decimals,
          enabled: true
        }))
    },
    network: DEFAULT_NETWORK,
    evmNetworks: catalog,
    readFirstPartySnapshot: () =>
      readFirstPartyDAppSessionSnapshot(backgroundState.accountNetworksCoordinator),
    manager: dappManager,
    approval: dappHandler,
    zcash: dappHandler,
    evm: backgroundState.evmDAppHandler,
    getActiveEvmChainId: async origin =>
      (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId(),
    bitcoin: backgroundState.bitcoinDAppHandler,
    bitcoinEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
    solana: backgroundState.solanaDAppHandler,
    near: backgroundState.nearDAppHandler,
    ...(solanaScope === undefined
      ? {}
      : {
          solanaScope: {
            chainId: solanaScope.chainId,
            chainName: solanaScope.displayName,
            iconChain: 'solana'
          }
        }),
    ...(nearScope === undefined
      ? {}
      : {
          nearScope: {
            chainId: nearScope.chainId,
            chainName: nearScope.displayName,
            iconChain: 'near'
          }
        }),
    dispatch: dispatchDAppChainRequest
  })
  priceStore.configure({
    userEvmAssets: userAssets.definitions,
    protocolAssets: backgroundState.intentsProtocolAssets,
    protocolPriceMappings: backgroundState.intentsProtocolPriceMappings,
    customEvmNetworks
  })
  if (DEFAULT_NETWORK === 'mainnet') {
    backgroundState.nearIntentsTransactionMonitor ??= new BackgroundNearIntentsTransactionMonitor()
  } else {
    backgroundState.nearIntentsTransactionMonitor = null
    await chrome.alarms.clear(NEAR_INTENTS_TRANSACTION_MONITOR_ALARM)
  }
  backgroundState.multichainRuntimeKey = nextKey

  await Promise.all([
    backgroundState.evmTransactionMonitor?.init(),
    backgroundState.bitcoinTransactionMonitor?.init(),
    backgroundServices.balanceStore.readCachedActive()
  ])
}

export function scheduleMultichainRuntimeReload(
  settings?: ChainEndpointSettings,
  force = false,
  cancelAwaitingApprovals = true
): Promise<void> {
  const operation = backgroundState.multichainRuntimeReady
    .catch(() => {})
    .then(async () => {
      const next = settings ?? (await chainEndpointSettingsCoordinator.read())
      return accountContextTransition.runActiveOperation(() =>
        reloadMultichainRuntime(next, force, cancelAwaitingApprovals)
      )
    })
  backgroundState.multichainRuntimeReady = operation
  return operation
}

export function getPortfolioSwapChainIds(): readonly number[] {
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  return RHEA_SWAP_CHAIN_CATALOG.filter(
    chain =>
      (chain.walletFamily === 'evm' &&
        evmFeatureRuntimePolicy.newOperationsEnabled &&
        networks.some(network => network.chainId === `eip155:${chain.apiChainId}`)) ||
      (chain.walletFamily === 'solana' && areSolanaOperationsEnabled()) ||
      (chain.walletFamily === 'near' && areNearOperationsEnabled())
  ).map(chain => chain.tokenListChainId)
}

export function refreshIntentsProtocolAssets(force = false): Promise<void> {
  if (
    DEFAULT_NETWORK !== 'mainnet' ||
    (!areSolanaOperationsEnabled() &&
      !areNearOperationsEnabled() &&
      !evmFeatureRuntimePolicy.newOperationsEnabled)
  ) {
    return Promise.resolve()
  }
  if (backgroundState.intentsProtocolAssetRefresh)
    return backgroundState.intentsProtocolAssetRefresh

  const applyCatalog = async (fullCatalog: readonly RheaSwapToken[]) => {
    if (fullCatalog.length === 0) throw new Error('Intents token catalog is unavailable')
    if (
      !force &&
      fullCatalog === backgroundState.intentsFullCatalogTokens &&
      backgroundState.intentsProtocolCatalogKey
    )
      return
    const key = JSON.stringify(
      fullCatalog.map(token => [
        token.assetId,
        token.symbol,
        token.blockchain,
        token.contractAddress,
        token.decimals,
        token.icon,
        token.coingeckoIcon,
        token.coingeckoId
      ])
    )
    backgroundState.intentsFullCatalogTokens = fullCatalog
    if (key === backgroundState.intentsProtocolCatalogKey && !force) return
    const walletTokens = fullCatalog.filter(
      token =>
        isRheaSwapWalletAssetToken(token) && resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
    )
    if (walletTokens.length > 0) {
      const catalog = createIntentsWalletAssetCatalog(walletTokens, DEFAULT_NETWORK)
      backgroundState.intentsProtocolAssets = catalog.definitions
      backgroundState.intentsProtocolAssetIds = Object.freeze(
        catalog.preferences.map(preference => preference.assetId)
      )
      backgroundState.intentsProtocolPriceMappings = catalog.priceMappings
      await backgroundState.tokenVisibility?.synchronizeProtocolDefaults(catalog.preferences)
    } else {
      backgroundState.intentsProtocolAssets = Object.freeze([])
      backgroundState.intentsProtocolAssetIds = Object.freeze([])
      backgroundState.intentsProtocolPriceMappings = Object.freeze([])
    }
    await refreshMultichainRuntimeForUserAssets(false)
    void refreshAssetPrices().catch(error => {
      console.warn(
        '[Intents assets] Market data refresh after catalog change failed:',
        error instanceof Error ? error.message : 'Unknown error'
      )
    })
    backgroundState.intentsProtocolCatalogKey = key
    const model = await backgroundServices.balanceStore.readCachedActive()
    if (model) void notifyBalanceChanged(model.scope)
  }
  const operation = (async () => {
    const input = { direction: 'from' as const, tokenListChainIds: getPortfolioSwapChainIds() }
    if (input.tokenListChainIds.length === 0) return
    const cached = getCachedBackgroundRheaSwapTokens()
    if (cached.length > 0) await applyCatalog(cached)
    await readBackgroundRheaSwapCatalog(input)
    const refreshed = getCachedBackgroundRheaSwapTokens()
    if (refreshed.length > 0 && refreshed !== cached) await applyCatalog(refreshed)
  })()
  backgroundState.intentsProtocolAssetRefresh = operation
  void operation.then(
    () => {
      if (backgroundState.intentsProtocolAssetRefresh === operation)
        backgroundState.intentsProtocolAssetRefresh = null
    },
    () => {
      if (backgroundState.intentsProtocolAssetRefresh === operation)
        backgroundState.intentsProtocolAssetRefresh = null
    }
  )
  return operation
}

export async function revealSettledSwapDestinationAsset(assetId: string): Promise<void> {
  await refreshIntentsProtocolAssets()
  const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  const asset = resolveManagedIntentsAssets(
    backgroundState.intentsFullCatalogTokens,
    DEFAULT_NETWORK,
    networks
  ).find(candidate => candidate.assetId === assetId)
  if (!asset) return
  const bundledEvmAsset =
    asset.management === 'evm' &&
    getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK).some(
      candidate =>
        candidate.chainId === asset.chainId &&
        candidate.namespace === 'erc20' &&
        candidate.reference.toLowerCase() === asset.reference.toLowerCase()
    )
  if (
    asset.management === 'evm' &&
    !bundledEvmAsset &&
    !backgroundState.userEvmAssetRecords.some(record => record.assetId === assetId)
  ) {
    const coordinator = backgroundState.userEvmAssetCoordinator
    if (!coordinator) return
    await coordinator.ensure({
      chainId: asset.chainId,
      contractAddress: asset.reference,
      expectedDecimals: asset.decimals,
      ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
    })
    await refreshMultichainRuntimeForUserAssets(false, [asset.chainId])
  }
  await backgroundState.tokenVisibility?.revealUserSelectedAsset(asset.assetId)
}

export async function refreshMultichainRuntimeForUserAssets(
  cancelAwaitingApprovals = true,
  chainIds?: readonly string[]
): Promise<void> {
  await scheduleMultichainRuntimeReload(undefined, true, cancelAwaitingApprovals)
  await backgroundServices.balanceStore.refreshActive(chainIds).catch(error => {
    console.warn('[User EVM Assets] Portfolio refresh after catalog change failed', error)
  })
}

export async function readTokenDisplayPolicy(): Promise<TokenDisplayPolicy> {
  const [overrides, allowedAssetIds] = await Promise.all([
    backgroundState.tokenVisibility?.readUserOverrides().catch(() => undefined),
    backgroundTokenTradability[DEFAULT_NETWORK].readAllowedAssetIds({
      evmNetworks: resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings()),
      detectedAssets: backgroundState.detectedEvmAssetRecords
    })
  ])
  return {
    allowedAssetIds,
    visibleAssetIds: new Set([
      ...(overrides?.visibleAssetIds ?? []),
      ...(DEFAULT_NETWORK === 'mainnet' ? MAINNET_STARTER_PORTFOLIO_ASSET_IDS : []),
      ...backgroundState.userEvmAssetRecords.flatMap(record =>
        record.source === 'user-added' ? [record.assetId] : []
      ),
      ...(DEFAULT_NETWORK === 'testnet'
        ? [
            ...backgroundState.userEvmAssetRecords.map(record => record.assetId),
            ...backgroundState.detectedEvmAssetRecords.map(record => record.assetId),
            ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
              .filter(asset => asset.kind === 'token')
              .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
          ]
        : [])
    ]),
    hiddenAssetIds: new Set(overrides?.hiddenAssetIds ?? [])
  }
}

export function evmDiscoveryTargets(active: AdditionalReceiveTargetsSnapshot) {
  const byAddress = new Map<string, Set<string>>()
  for (const target of active.targets) {
    if (target.kind !== 'evm') continue
    const address = target.address.toLowerCase()
    const chains = byAddress.get(address) ?? new Set<string>()
    chains.add(target.chainId)
    byAddress.set(address, chains)
  }
  return byAddress
}

export async function publishDetectedEvmAssets(chainIds?: readonly string[]): Promise<void> {
  await refreshMultichainRuntimeForUserAssets(false, chainIds)
  const model = await backgroundServices.balanceStore.readCachedActive()
  if (model) await notifyBalanceChanged(model.scope)
}

export async function discoverIncomingEvmTokens(
  scope: PortfolioScope,
  main: string,
  receipts: readonly EvmTokenReceipt[]
): Promise<void> {
  const coordinator = backgroundState.detectedEvmAssetCoordinator
  if (
    !coordinator ||
    backgroundState.networkRestartRequired ||
    backgroundState.walletLockCleanupPending ||
    !(await coordinator.hasActivityWork(receipts)) ||
    !(await credentialSession.hasUnlockSession())
  )
    return
  const active = await backgroundState.additionalReceiveTargetsCoordinator.readActive(scope)
  if (!active || coordinator !== backgroundState.detectedEvmAssetCoordinator) return
  const address = main.toLowerCase()
  const enabled = evmDiscoveryTargets(active).get(address)
  if (!enabled) return
  const incoming = receipts.filter(receipt => enabled.has(receipt.chainId))
  if (!incoming.length) return
  const known = new Set([
    ...backgroundState.userEvmAssetRecords.map(record => record.assetId),
    ...backgroundState.intentsProtocolAssetIds
  ])
  const chainIds = [...new Set(incoming.map(receipt => receipt.chainId))]
  const changed = await coordinator.refreshFromActivity(incoming, known, async () => {
    const current = await backgroundState.additionalReceiveTargetsCoordinator.readActive(scope)
    if (!current || current.generationId !== active.generationId) return false
    const chains = evmDiscoveryTargets(current).get(address)
    return (
      chainIds.every(id => chains?.has(id)) &&
      !backgroundState.networkRestartRequired &&
      !backgroundState.walletLockCleanupPending &&
      (await credentialSession.hasUnlockSession())
    )
  })
  if (changed) await publishDetectedEvmAssets(chainIds)
}

export async function refreshDetectedEvmAssetsForActiveAccount(
  scope: PortfolioScope,
  force = false
): Promise<void> {
  const coordinator = backgroundState.detectedEvmAssetCoordinator
  if (!coordinator) return
  const active = await backgroundState.additionalReceiveTargetsCoordinator.readActive(scope)
  if (!active || coordinator !== backgroundState.detectedEvmAssetCoordinator) return
  const key = JSON.stringify([active.generationId, active.keyDomainId, active.accountId])
  const pending = tokenDiscoveryRefreshes.get(key)
  if (pending && force) await pending
  if (coordinator !== backgroundState.detectedEvmAssetCoordinator) return
  return (
    tokenDiscoveryRefreshes.get(key) ??
    tokenDiscoveryRefreshes.start([key], async () => {
      const targets = [...evmDiscoveryTargets(active)].map(([address, chains]) => ({
        address,
        chainIds: [...chains]
      }))
      if (await coordinator.refresh(targets, { force })) await publishDetectedEvmAssets()
    })
  )
}

backgroundOperations.updateChainEndpointSettings = updateChainEndpointSettings
