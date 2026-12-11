import { request } from '@/lib/runtime-request'
import {
  BackgroundNearIntentsTransactionMonitor,
  type createBackgroundRheaSwapEvmSignatureCoordinator,
  createBackgroundRheaSwapNearCoordinator,
  createBackgroundRheaSwapSolanaCoordinator,
  NEAR_INTENTS_TRANSACTION_MONITOR_ALARM,
  type RheaSwapNearCoordinator,
  type RheaSwapService,
  type RheaSwapSolanaCoordinator
} from '@/services/swap/dispatch'
import type { BackgroundSwapService } from '@/services/swap/runtime'
import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'
import { trackEvent } from '@/background/platform/analytics/reporter'
import { openTokenManager } from '../../account/token-manager-window'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import { dappHandler } from '../../dapp/shared/dapp-handler'
import {
  attachShieldFundingRuntime,
  createBackgroundShieldFundingRuntime
} from '@/services/shield/funding-runtime'
import {
  createBackgroundShieldRuntime,
  type BackgroundShieldRuntimeDeps,
  type ShieldRuntime
} from '@/services/shield/runtime'
import {
  ChromeConfidentialFundingStore,
  CONFIDENTIAL_FUNDING_MONITOR_ALARM,
  type ConfidentialFundingCoordinator
} from '@/services/shield/dispatch'
import { backgroundZcashWalletRuntime } from '../zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { transactionMonitor } from '../../swap/transaction-monitor'
import type { ActivityNotifications } from '../../activity/activity-notifications'
import { useWalletStore, rehydrateWalletStore, waitForHydration } from '@/store/wallet-store'
import { syncScheduler } from '../zcash/sync-scheduler'
import {
  getChainEndpointRuntimeKey,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import { BackgroundEvmTransactionMonitor } from '../evm/evm-transaction-monitor'
import { createBackgroundEvmPortfolioCoordinator } from '../evm/evm-balance'
import type { BalanceStore } from '@/store/balance/background'
import { ChromeDetectedNearAssetCatalogRepository } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import { createBackgroundActivityCoordinator } from '../../activity/activity'
import { discoverZcashTransparentReceipts } from '../zcash/zcash-receive-confirmations'
import type { ChainAccount } from '@/core/accounts/domain'
import { getZcashChainId, type AssetDefinitionInput } from '@/core/chains/registry'
import type {
  DetectedEvmAssetCoordinator,
  UserEvmAssetCoordinator
} from '@/infrastructure/chains/evm'
import type { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability,
  type BackgroundEvmTransferRouter
} from '../evm/evm-transfer'
import { applyTokenDisplayPolicy, type TokenDisplayPolicy } from '@/core/portfolio'
import type {
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { accountContextTransition } from '../../account/account-context-transition'
import { createBackgroundAdditionalReceiveTargetsCoordinator } from '../../receive/receive-targets'
import { createBackgroundAccountNetworksCoordinator } from '../../account/account-networks'
import { initializeEvmSiteNetworks } from '../../dapp/connections/wallet-dapp-evm-networks'
import { createBackgroundEvmDAppHandler } from '../../dapp/evm/evm-dapp'
import { EvmDAppOriginRuntime } from '../../dapp/evm/evm-dapp-origin-runtime'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { createBackgroundBitcoinDAppHandler } from '../../dapp/bitcoin/bitcoin-dapp'
import { createBackgroundSolanaDAppHandler } from '../../dapp/solana/solana-dapp'
import { createBackgroundNearDAppHandler } from '../../dapp/near/near-dapp'
import { BackgroundMultichainSessionDAppHandler } from '../../dapp/connections/multichain-session-dapp-handler'
import { readFirstPartyDAppSessionSnapshot } from '../../dapp/connections/first-party-dapp-session'
import type { createDAppChainRouter } from '../../dapp/shared/chain-router'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { BackgroundBitcoinTransactionMonitor } from '../bitcoin/bitcoin-transaction-monitor'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from '../bitcoin/bitcoin-transfer'
import {
  type ChainEndpointSettingsCoordinator,
  resolveConfiguredBitcoinRpcUrl
} from './chain-endpoint-settings'
import type { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { dappManager } from '@/core/dapp/dapp-manager'
import { createBackgroundSolanaTransferController } from '../solana/solana-transfer'
import { createBackgroundNativeTransactionMonitor } from './native-transaction-monitor'
import { createBackgroundNearTransferController } from '../near/near-transfer'
import type { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import { createBackgroundUserEvmAssetRuntime } from '../../account/user-evm-assets'
import type {
  NearIntentsToken,
  IntentsProtocolAssetPriceMapping
} from '@/services/clients/near-intents/types'
import type { createBackgroundAssetPriceStore } from '@/store/price/background'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'

export type ShieldRuntimeDependencies = Pick<
  BackgroundShieldRuntimeDeps,
  'assertActiveAccountScope' | 'prepareWalletCore' | 'executeZcashTransaction'
> & { readonly swapShieldRuntime: SwapShieldRuntime }

interface MultichainRuntimeDependencies extends ShieldRuntimeDependencies {
  areSolanaOperationsEnabled: () => boolean
  areNearOperationsEnabled: () => boolean
  assetPriceStore: Promise<ReturnType<typeof createBackgroundAssetPriceStore>>
  evmFeatureRuntimePolicy: ReturnType<typeof resolveEvmFeatureRuntimePolicy>
  bitcoinFeatureRuntimePolicy: ReturnType<typeof resolveBitcoinFeatureRuntimePolicy>
  balanceStore: BalanceStore
  readDirectoryNearPrivateExecutionAddress: (
    keyDomainId: string,
    accountId: string,
    chainId: string
  ) => Promise<string | null>
  activityNotifications: ActivityNotifications
  networkSwitchBitcoinDerivation: BitcoinMultichainDerivationClient
  accountNetworksPeaDerivation: EvmMultichainSigningClient
  requireCurrentPrivateSwapQuote: BackgroundSwapService['requireCurrentPrivateSwapQuote']
  confidentialFundingStore: ChromeConfidentialFundingStore
  rheaSwapService: RheaSwapService | null
  handleEvmDAppNetworkRequest: NonNullable<Parameters<typeof createBackgroundEvmDAppHandler>[2]>
  rheaSwapEvmSignatureCoordinator: ReturnType<
    typeof createBackgroundRheaSwapEvmSignatureCoordinator
  > | null
  readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  dispatchDAppChainRequest: ReturnType<typeof createDAppChainRouter>
  chainEndpointSettingsCoordinator: ChainEndpointSettingsCoordinator
  notifyEvmSiteChainChanged: (origin: string, previousChainId: string) => Promise<void>
  isRestartRequired: () => boolean
  protocolCatalog: {
    readonly assets: readonly AssetDefinitionInput[]
    readonly tokens: readonly NearIntentsToken[]
    readonly priceMappings: readonly IntentsProtocolAssetPriceMapping[]
  }
}

type NativeTransactionMonitor = ReturnType<typeof createBackgroundNativeTransactionMonitor>

export class BackgroundMultichainRuntime {
  evmTransactionMonitor: BackgroundEvmTransactionMonitor | null = null
  bitcoinTransactionMonitor: BackgroundBitcoinTransactionMonitor | null = null
  nearIntentsTransactionMonitor: BackgroundNearIntentsTransactionMonitor | null = null
  solanaTransactionMonitor: NativeTransactionMonitor | null = null
  nearTransactionMonitor: NativeTransactionMonitor | null = null
  evmPortfolioConformanceCoordinator: ReturnType<
    typeof createBackgroundEvmPortfolioCoordinator
  > | null = null
  activityCoordinator!: ReturnType<typeof createBackgroundActivityCoordinator>
  userEvmAssetCoordinator: UserEvmAssetCoordinator | null = null
  detectedEvmAssetCoordinator: DetectedEvmAssetCoordinator | null = null
  tokenVisibility: ChromeTokenVisibilityRepository | null = null
  userEvmAssetRecords: readonly UserEvmAssetRecord[] = Object.freeze([])
  detectedEvmAssetRecords: readonly DetectedEvmAssetRecord[] = Object.freeze([])
  additionalReceiveTargetsCoordinator!: ReturnType<
    typeof createBackgroundAdditionalReceiveTargetsCoordinator
  >
  accountNetworksCoordinator!: ReturnType<typeof createBackgroundAccountNetworksCoordinator>
  evmTransferController: ReturnType<typeof createBackgroundEvmTransferRuntime>['activeController'] =
    null
  evmTransferRouter: BackgroundEvmTransferRouter | null = null
  shieldRuntime: ShieldRuntime | null = null

  confidentialFundingCoordinator: ConfidentialFundingCoordinator | null = null
  bitcoinTransferController: ReturnType<typeof createBackgroundBitcoinTransferController> | null =
    null
  solanaTransferController: ReturnType<typeof createBackgroundSolanaTransferController> | null =
    null
  rheaSwapSolanaCoordinator: RheaSwapSolanaCoordinator | null = null
  nearTransferController: ReturnType<typeof createBackgroundNearTransferController> | null = null
  rheaSwapNearCoordinator: RheaSwapNearCoordinator | null = null
  evmDAppHandler!: ReturnType<typeof createBackgroundEvmDAppHandler>
  evmDAppOrigins!: EvmDAppOriginRuntime
  bitcoinDAppHandler!: ReturnType<typeof createBackgroundBitcoinDAppHandler>
  solanaDAppHandler: ReturnType<typeof createBackgroundSolanaDAppHandler> | null = null
  nearDAppHandler: ReturnType<typeof createBackgroundNearDAppHandler> | null = null
  multichainSessionDAppHandler: BackgroundMultichainSessionDAppHandler | null = null
  private runtimeKey = ''
  currentDAppEvmRuntimeGeneration = crypto.randomUUID()
  private readiness: Promise<void>

  constructor(
    networkReady: Promise<unknown>,
    private readonly deps: MultichainRuntimeDependencies
  ) {
    this.readiness = networkReady.then(() => undefined)
  }

  get ready(): Promise<void> {
    return this.readiness
  }

  get key(): string {
    return this.runtimeKey
  }

  updateChainEndpointSettings(
    update: () => Promise<ChainEndpointSettings>
  ): Promise<ChainEndpointSettings> {
    const previousReadiness = this.readiness
    let reconfiguring = false
    const operation = previousReadiness
      .catch(() => {})
      .then(() =>
        accountContextTransition.runActiveOperation(async () => {
          const previous = await this.deps.chainEndpointSettingsCoordinator.read()
          const siteChains = new Map<string, string>()
          for (const connection of await dappManager.getAllConnections()) {
            const state = await dappManager.getEvmNetworkState(connection.origin)
            if (state) siteChains.set(connection.origin, state.activeChainId)
          }
          const result = await update()
          reconfiguring = true
          const reloaded = await this.reloadMultichainRuntime(result)
          await Promise.all(
            [...siteChains].map(([origin, chainId]) =>
              this.deps.notifyEvmSiteChainChanged(origin, chainId)
            )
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
          return { result, reloaded }
        })
      )
      .then(async outcome => {
        if (outcome.reloaded) await this.recoverMonitoredTransactions()
        return outcome.result
      })
    // Validation and concurrent-edit rejections leave the existing runtime ready.
    this.readiness = operation.then(
      () => undefined,
      error => {
        if (reconfiguring) throw error
        return previousReadiness
      }
    )
    void this.readiness.catch(() => {})
    return operation
  }

  private async reloadMultichainRuntime(
    settings: ChainEndpointSettings,
    force = false,
    cancelAwaitingApprovals = true
  ): Promise<boolean> {
    const solanaOperationsEnabled = this.deps.areSolanaOperationsEnabled()
    const nearOperationsEnabled = this.deps.areNearOperationsEnabled()
    const nextKey = getChainEndpointRuntimeKey(settings)
    if (!force && nextKey === this.runtimeKey) return false
    const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
    const activeEvm = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
    const previousEvmChainId = this.evmDAppHandler?.getCaip2ChainId()
    await initializeEvmSiteNetworks(
      dappManager,
      previousEvmChainId && catalog.some(network => network.chainId === previousEvmChainId)
        ? previousEvmChainId
        : activeEvm.chainId
    )
    const isRuntimeReconfiguration = this.runtimeKey !== ''
    const endpointRuntimeChanged = isRuntimeReconfiguration && nextKey !== this.runtimeKey
    const shouldCancelAwaitingApprovals = isRuntimeReconfiguration && cancelAwaitingApprovals
    if (endpointRuntimeChanged || shouldCancelAwaitingApprovals) {
      this.currentDAppEvmRuntimeGeneration = crypto.randomUUID()
      this.evmDAppHandler?.deactivate()
      this.evmDAppOrigins?.deactivate()
    }
    const customEvmNetworks = catalog.filter(network => network.source === 'custom')
    const priceStore = await this.deps.assetPriceStore
    const userAssets = await createBackgroundUserEvmAssetRuntime(
      catalog,
      customEvmNetworks,
      priceStore
    )
    this.userEvmAssetCoordinator = userAssets.coordinator
    this.detectedEvmAssetCoordinator = userAssets.detectedCoordinator
    this.tokenVisibility = userAssets.visibility
    this.userEvmAssetRecords = userAssets.records
    this.detectedEvmAssetRecords = userAssets.detectedRecords
    if (userAssets.catalogStatus === 'error') {
      console.warn(
        '[User EVM Assets] Stored catalog failed validation; built-in assets remain active'
      )
    }
    const bitcoinRpcUrl = resolveConfiguredBitcoinRpcUrl(settings)

    if (shouldCancelAwaitingApprovals) {
      await this.evmTransferRouter?.cancelAllAwaitingApprovals()
      await this.solanaTransferController?.cancelAllAwaitingApprovals()
      await this.nearTransferController?.cancelAllAwaitingApprovals()
    }
    await reloadBackgroundBitcoinRuntime(bitcoinRpcUrl, shouldCancelAwaitingApprovals)

    this.evmTransactionMonitor = this.deps.evmFeatureRuntimePolicy.transactionRecoveryEnabled
      ? new BackgroundEvmTransactionMonitor(catalog)
      : null
    this.bitcoinTransactionMonitor = this.deps.bitcoinFeatureRuntimePolicy
      .transactionRecoveryEnabled
      ? new BackgroundBitcoinTransactionMonitor(bitcoinRpcUrl)
      : null
    this.evmPortfolioConformanceCoordinator = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
      ? createBackgroundEvmPortfolioCoordinator(activeEvm)
      : null
    const knownAssetIds = new Set(
      [
        ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks),
        ...userAssets.definitions,
        ...this.deps.protocolCatalog.assets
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
    this.deps.balanceStore.configure(
      catalog,
      customEvmNetworks,
      userAssets.definitions,
      this.deps.protocolCatalog.assets,
      settings,
      {
        detectedAssets: detectedNearAssets,
        resolvePrivateExecutionAddress: (chainAccount: ChainAccount) =>
          this.deps.readDirectoryNearPrivateExecutionAddress(
            chainAccount.scope.keyDomainId,
            chainAccount.scope.accountId,
            chainAccount.scope.chainId
          )
      }
    )
    this.activityCoordinator = createBackgroundActivityCoordinator(
      bitcoinRpcUrl,
      settings,
      (scope, chainId, mode) =>
        this.deps.activityNotifications.historyRead(
          { ...scope, network: DEFAULT_NETWORK },
          chainId,
          mode
        ),
      async scope => {
        await rehydrateWalletStore()
        const network = DEFAULT_NETWORK
        const zcashChainId = getZcashChainId(network)
        const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
        if (
          account &&
          isAccountChainEnabled(account, network, 'zcash', zcashChainId) &&
          (await discoverZcashTransparentReceipts(network, scope.keyDomainId, account))
        ) {
          this.deps.activityNotifications.historyRead({ ...scope, network }, zcashChainId)
        }
      },
      () => {
        if (!this.deps.isRestartRequired()) {
          void request({ type: 'activity/status' }).catch(() => {})
        }
      },
      (scope, chainId) =>
        this.deps.readDirectoryNearPrivateExecutionAddress(
          scope.keyDomainId,
          scope.accountId,
          chainId
        )
    )
    this.additionalReceiveTargetsCoordinator = createBackgroundAdditionalReceiveTargetsCoordinator(
      customEvmNetworks,
      () => this.deps.balanceStore.readBitcoinAddressBalances()
    )
    this.accountNetworksCoordinator = createBackgroundAccountNetworksCoordinator(
      customEvmNetworks,
      this.deps.networkSwitchBitcoinDerivation,
      this.deps.accountNetworksPeaDerivation,
      scope => {
        if (scope.chainId !== getZcashChainId(DEFAULT_NETWORK)) return null
        return (
          useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
            ?.networkAddresses?.[DEFAULT_NETWORK]?.shielded || null
        )
      }
    )
    const evmTransferRuntime =
      this.deps.evmFeatureRuntimePolicy.newOperationsEnabled &&
      hasBackgroundEvmTransferCapability(activeEvm)
        ? createBackgroundEvmTransferRuntime(
            catalog,
            activeEvm,
            userAssets.definitions,
            this.deps.requireCurrentPrivateSwapQuote,
            async graph => {
              if (!graph.root.intent?.shield) return
              const coordinator = this.confidentialFundingCoordinator
              if (!coordinator) throw new Error('Shield funding is unavailable')
              await coordinator.assertSpeedUpAllowed(graph)
            }
          )
        : null
    this.evmTransferController = evmTransferRuntime?.activeController ?? null
    this.evmTransferRouter = evmTransferRuntime?.router ?? null
    this.confidentialFundingCoordinator = this.deps.evmFeatureRuntimePolicy.newOperationsEnabled
      ? createBackgroundShieldFundingRuntime({
          evmNetworks: catalog,
          customEvmNetworks,
          userEvmAssets: userAssets.definitions,
          protocolAssets: this.deps.protocolCatalog.assets,
          protocolTokens: this.deps.protocolCatalog.tokens,
          endpointSettings: settings,
          store: this.deps.confidentialFundingStore,
          balanceStore: this.deps.balanceStore,
          runtime: this.deps.swapShieldRuntime
        })
      : null
    this.shieldRuntime = createBackgroundShieldRuntime({
      confidentialFundingCoordinator: this.confidentialFundingCoordinator,
      readAccountCatalog: this.deps.swapShieldRuntime.readAccountCatalog,
      assertActiveAccountScope: this.deps.assertActiveAccountScope,
      prepareWalletCore: this.deps.prepareWalletCore,
      executeZcashTransaction: this.deps.executeZcashTransaction,
      wallet: this.deps.swapShieldRuntime.wallet
    })
    attachShieldFundingRuntime(this.confidentialFundingCoordinator, {
      transactionMonitor,
      resumeRecovery: !isRuntimeReconfiguration
    })
    if (isRuntimeReconfiguration && this.confidentialFundingCoordinator) {
      void chrome.alarms
        .create(CONFIDENTIAL_FUNDING_MONITOR_ALARM, { delayInMinutes: 0.1 })
        .catch(() => {})
    }
    this.bitcoinTransferController =
      this.deps.bitcoinFeatureRuntimePolicy.newOperationsEnabled &&
      hasBackgroundBitcoinTransferCapability()
        ? createBackgroundBitcoinTransferController()
        : null
    this.solanaTransferController = solanaOperationsEnabled
      ? createBackgroundSolanaTransferController(this.deps.protocolCatalog.assets, settings)
      : null
    this.rheaSwapSolanaCoordinator =
      solanaOperationsEnabled && this.deps.rheaSwapService
        ? createBackgroundRheaSwapSolanaCoordinator(
            this.deps.rheaSwapService,
            settings,
            this.deps.swapShieldRuntime
          )
        : null
    this.solanaTransactionMonitor = this.solanaTransferController
      ? createBackgroundNativeTransactionMonitor('solana', this.solanaTransferController, settings)
      : null
    this.nearTransferController = nearOperationsEnabled
      ? createBackgroundNearTransferController(this.deps.protocolCatalog.assets, settings)
      : null
    this.rheaSwapNearCoordinator =
      nearOperationsEnabled && this.deps.rheaSwapService
        ? createBackgroundRheaSwapNearCoordinator(
            this.deps.rheaSwapService,
            settings,
            this.deps.swapShieldRuntime
          )
        : null
    this.nearTransactionMonitor = this.nearTransferController
      ? createBackgroundNativeTransactionMonitor('near', this.nearTransferController, settings)
      : null
    const nextEvmDAppHandler = createBackgroundEvmDAppHandler(
      this.evmTransferController,
      activeEvm,
      this.deps.handleEvmDAppNetworkRequest,
      this.deps.rheaSwapService && this.deps.rheaSwapEvmSignatureCoordinator
        ? {
            service: this.deps.rheaSwapService,
            signatureCoordinator: this.deps.rheaSwapEvmSignatureCoordinator
          }
        : undefined
    )
    this.evmDAppHandler = nextEvmDAppHandler
    this.evmDAppOrigins = new EvmDAppOriginRuntime({
      readChainId: async origin =>
        (await dappManager.getEvmNetworkState(origin))?.activeChainId ?? activeEvm.chainId,
      createHandler: chainId => {
        const network = catalog.find(item => item.chainId === chainId)
        if (!network)
          throw new Eip1193ProviderError(4902, 'The site network is no longer configured.')
        return createBackgroundEvmDAppHandler(
          evmTransferRuntime?.controllers.get(chainId) ?? null,
          network,
          this.deps.handleEvmDAppNetworkRequest,
          this.deps.rheaSwapService && this.deps.rheaSwapEvmSignatureCoordinator
            ? {
                service: this.deps.rheaSwapService,
                signatureCoordinator: this.deps.rheaSwapEvmSignatureCoordinator
              }
            : undefined
        )
      }
    })
    this.bitcoinDAppHandler = createBackgroundBitcoinDAppHandler(
      this.bitcoinTransferController,
      bitcoinRpcUrl
    )
    this.solanaDAppHandler = solanaOperationsEnabled
      ? createBackgroundSolanaDAppHandler(settings)
      : null
    this.nearDAppHandler = nearOperationsEnabled ? createBackgroundNearDAppHandler(settings) : null
    const solanaScope = solanaOperationsEnabled
      ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
      : undefined
    const nearScope = nearOperationsEnabled
      ? resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
      : undefined
    this.multichainSessionDAppHandler = new BackgroundMultichainSessionDAppHandler({
      openTokenManager,
      readTokenList: async scope => {
        const model = await this.deps.balanceStore.readCachedActive()
        if (
          !model ||
          model.scope.keyDomainId !== scope.keyDomainId ||
          model.scope.accountId !== scope.accountId
        ) {
          throw new Error('Wallet account changed')
        }
        const visible = applyTokenDisplayPolicy(model, await this.deps.readTokenDisplayPolicy())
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
      analytics: trackEvent,
      network: DEFAULT_NETWORK,
      evmNetworks: catalog,
      readFirstPartySnapshot: () =>
        readFirstPartyDAppSessionSnapshot(this.accountNetworksCoordinator),
      manager: dappManager,
      approval: dappHandler,
      zcash: dappHandler,
      evm: this.evmDAppHandler,
      getActiveEvmChainId: async origin =>
        (await this.evmDAppOrigins.get(origin)).getCaip2ChainId(),
      bitcoin: this.bitcoinDAppHandler,
      bitcoinEnabled: this.deps.bitcoinFeatureRuntimePolicy.newOperationsEnabled,
      solana: this.solanaDAppHandler,
      near: this.nearDAppHandler,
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
      dispatch: this.deps.dispatchDAppChainRequest
    })
    priceStore.configure({
      userEvmAssets: userAssets.definitions,
      protocolAssets: this.deps.protocolCatalog.assets,
      protocolPriceMappings: this.deps.protocolCatalog.priceMappings,
      customEvmNetworks
    })
    if (DEFAULT_NETWORK === 'mainnet') {
      this.nearIntentsTransactionMonitor ??= new BackgroundNearIntentsTransactionMonitor()
    } else {
      this.nearIntentsTransactionMonitor = null
      await chrome.alarms.clear(NEAR_INTENTS_TRANSACTION_MONITOR_ALARM)
    }
    this.runtimeKey = nextKey
    return true
  }

  // Solana and NEAR recovery take the account operation lock themselves.
  // Running that poll inside reload's lock waits on the lock reload still holds.
  private recoverMonitoredTransactions(): Promise<unknown> {
    return Promise.all([
      this.evmTransactionMonitor?.init(),
      this.bitcoinTransactionMonitor?.init(),
      this.solanaTransactionMonitor?.init(),
      this.nearTransactionMonitor?.init(),
      this.deps.balanceStore.readCachedActive()
    ])
  }

  scheduleReload(
    settings?: ChainEndpointSettings,
    force = false,
    cancelAwaitingApprovals = true
  ): Promise<void> {
    const operation = this.readiness
      .catch(() => {})
      .then(async () => {
        const next = settings ?? (await this.deps.chainEndpointSettingsCoordinator.read())
        const reloaded = await accountContextTransition.runActiveOperation(() =>
          this.reloadMultichainRuntime(next, force, cancelAwaitingApprovals)
        )
        if (reloaded) await this.recoverMonitoredTransactions()
      })
    this.readiness = operation
    return operation
  }
}
