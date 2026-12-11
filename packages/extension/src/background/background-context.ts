import type { WalletCleanupCoordinator } from '@/background/wallet/wallet-cleanup'
import type { AutoLockCoordinator } from '@/background/wallet/session/auto-lock'
import type { WalletSessionLifecycle } from '@/background/wallet/session/session-lifecycle'
import type { ActivityNotifications } from '@/background/activity/activity-notifications'
import type { BackgroundMultichainRuntime } from '@/background/network/shared/multichain-runtime'
import type { ChainEndpointSettingsCoordinator } from '@/background/network/shared/chain-endpoint-settings'
import type { createZcashAccountOperations } from '@/background/network/zcash/zcash-account-operations'
import type { assertActiveBackgroundAccountScope } from '@/background/network/zcash/zcash-account-operations'
import type { createCrossChainMonitorRuntime } from '@/background/swap/cross-chain-monitor-runtime'
import type { createDAppChainRouter } from '@/background/dapp/shared/chain-router'
import type { MessageHandler } from '@/background/message-dispatch'
import type { ProtocolAssetCatalogSnapshot } from '@/background/price/protocol-asset-catalog'
import type { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories/indexed-db-storage-v2-repository'
import type { BalanceStore } from '@/store/balance/background'
import type { AssetPriceStore } from '@/store/price/background'
import type { Network } from '@/types/wallet'
import type { KeyDomainId } from '@/core/keyring/domain/key-domain'
import type { AccountId } from '@/core/accounts/domain/account'
import type { TokenDisplayPolicy, PortfolioScope } from '@/core/portfolio'
import type { AssetPriceReadModel } from '@/core/prices/asset-price'
import type { ParsedEip1193ChainRequest } from '@/core/dapp/eip1193'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import type { HardwarePcztPendingReview } from '@/background/hardware/pczt-flow'
import type { ChromeConfidentialFundingStore } from '@/services/shield/dispatch'
import type {
  CombinedEvmSwap,
  RheaSwapEvmSignatureCoordinator,
  RheaSwapService,
  RheaSwapTransactionMonitor
} from '@/services/swap/dispatch'
import type { BackgroundSwapService } from '@/services/swap/runtime'
import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'

type ZcashAccountOperations = ReturnType<typeof createZcashAccountOperations>

export interface BackgroundStorageChangeHandler {
  (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: chrome.storage.AreaName
  ): void
}

export interface BackgroundWalletPeer {
  readonly storageRepository: IndexedDbStorageV2Repository
  readonly autoLock: AutoLockCoordinator
  readonly cleanupCoordinator: WalletCleanupCoordinator
  readonly readActiveWalletScope: () => Promise<{
    readonly network: Network
    readonly keyDomainId: KeyDomainId
    readonly accountId: AccountId
  } | null>
  readonly promptUnlock: (options?: { readonly restoreZcashRuntime?: boolean }) => Promise<void>
  readonly assertViewingKeyExportAvailable: (signal?: AbortSignal) => void
  readonly assertCurrentZcashNetworkEnabled: () => Promise<void>
  handleAlarm(name: string): boolean
  handleStorageChange: BackgroundStorageChangeHandler
}

export interface BackgroundPortfolioPeer {
  readonly assetPriceStore: Promise<AssetPriceStore>
  readonly readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  readonly readAssetPrices: () => Promise<AssetPriceReadModel>
  readonly refreshAssetPrices: (assetId?: string) => Promise<AssetPriceReadModel | null>
  readonly refreshDetectedEvmAssetsForActiveAccount: (
    scope: PortfolioScope,
    force?: boolean
  ) => Promise<void>
  handleEarlyAlarm(name: string): boolean
  handleAlarm(name: string): boolean
}

export interface BackgroundActivityPeer {
  readonly notifications: ActivityNotifications
  handleAlarm(name: string): boolean
}

export interface BackgroundSwapPeer {
  readonly readSnapshot: () => ProtocolAssetCatalogSnapshot
  readonly refreshMultichainRuntimeForUserAssets: (
    cancelAwaitingApprovals?: boolean,
    chainIds?: readonly string[]
  ) => Promise<void>
  readonly refreshIntentsProtocolAssets: (force?: boolean) => Promise<void>
  readonly confidentialFundingStore: ChromeConfidentialFundingStore
  readonly rheaSwapService: RheaSwapService | null
  readonly rheaSwapEvmSignatureCoordinator: RheaSwapEvmSignatureCoordinator | null
  readonly rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
  readonly combinedEvmSwap: CombinedEvmSwap
  readonly requireCurrentPrivateSwapQuote: BackgroundSwapService['requireCurrentPrivateSwapQuote']
  readonly swapShieldRuntime: SwapShieldRuntime
  readonly readDirectoryNearPrivateExecutionAddress: (
    keyDomainId: string,
    accountId: string,
    chainId: string
  ) => Promise<string | null>
  readonly crossChainMonitors: ReturnType<typeof createCrossChainMonitorRuntime>
  prepareStartupCaches(): void
  prewarmStartupCatalogs(): void
  handleEarlyAlarm(name: string): boolean
  handleAlarm(name: string): boolean
}

export interface BackgroundNetworkPeer {
  readonly synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
  readonly chainEndpointSettingsCoordinator: ChainEndpointSettingsCoordinator
  handleEarlyAlarm(name: string): boolean
  handleAlarm(name: string): boolean
  onSuspend(): void
}

export interface BackgroundDappPeer {
  readonly handleEvmDAppNetworkRequest: (
    requested: ParsedEip1193ChainRequest,
    origin: string,
    action: 'switch' | 'add',
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string }
  ) => Promise<void>
  readonly notifyEvmSiteChainChanged: (origin: string, previousChainId: string) => Promise<void>
  readonly notifyEvmAccountsChanged: () => Promise<void>
  readonly dispatchDAppChainRequest: ReturnType<typeof createDAppChainRouter>
  readonly createProviderHandlers: () => Readonly<Record<string, MessageHandler>>
}

export interface BackgroundZcashPeer extends Pick<
  ZcashAccountOperations,
  | 'captureAccountSwitchCompletion'
  | 'handleAddWalletAccount'
  | 'handleInspectNextZcashAccountHistory'
  | 'handleResyncZcashWallet'
  | 'invalidateRecoveryScope'
  | 'prepareWalletCoreForTx'
  | 'withSelectedZcashAccountOperation'
  | 'withZcashAccountOperation'
> {
  readonly transactionAccountRuntime: {
    readonly assertActiveAccount: typeof assertActiveBackgroundAccountScope
    readonly prepareAccount: ZcashAccountOperations['prepareWalletCoreForTx']
  }
  readonly assertHardwareDAppBinding: (request: HardwareSignRequest) => Promise<void>
  readonly ensurePendingHardwareTransactionRecord: (
    accountKey: string,
    transactionId: string,
    review: HardwarePcztPendingReview
  ) => Promise<void>
  readonly recordUncertainBroadcast: (
    accountKey: string,
    transactionId: string,
    txHash: string,
    txHashes?: string[]
  ) => Promise<void>
  readonly executeShield: (
    params: Readonly<Record<string, unknown>>,
    runtime: {
      readonly withAccountOperation: ZcashAccountOperations['withZcashAccountOperation']
      readonly getConfidentialFundingCoordinator: () => BackgroundMultichainRuntime['confidentialFundingCoordinator']
      readonly rheaMonitoringEnabled: boolean
    }
  ) => Promise<void>
  silentInitializeWasm(): Promise<void>
  applyRefreshedZcashRpcPool(fromStorage?: boolean): Promise<void>
  handleAlarm(name: string): boolean
  handleStorageChange: BackgroundStorageChangeHandler
}

export interface BackgroundStartupPeer {
  reconcileCredentialSession(): void
  handleEarlyAlarm(name: string): boolean
}

export interface BackgroundPrivacyPeer {
  readonly prewarmNym: () => void
}

export interface BackgroundPeers {
  readonly wallet: BackgroundWalletPeer
  readonly portfolio: BackgroundPortfolioPeer
  readonly activity: BackgroundActivityPeer
  readonly swap: BackgroundSwapPeer
  readonly network: BackgroundNetworkPeer
  readonly dapp: BackgroundDappPeer
  readonly zcash: BackgroundZcashPeer
  readonly startup: BackgroundStartupPeer
  readonly privacy: BackgroundPrivacyPeer
}

export interface BackgroundRuntimeDependencies {
  readonly context: BackgroundContext
  readonly peers: () => BackgroundPeers
}

export interface BackgroundContext {
  readonly restart: {
    isRequired(): boolean
    markRequired(required: boolean): void
  }
  readonly runtimeNetworkReady: Promise<Network>
  resolveRuntimeNetworkReady(value: Network | PromiseLike<Network>): void
  readonly trustedStorageAccessReady: Promise<boolean>
  resolveTrustedStorageAccessReady(value: boolean): void
  readonly multichainStartupReady: Promise<void>
  resolveMultichainStartupReady(): void
  rejectMultichainStartupReady(error: unknown): void
  readonly networkServicesReady: Promise<void>
  resolveNetworkServicesReady(value: void | PromiseLike<void>): void
  readonly balanceStore: BalanceStore
  provideBalanceStore(store: BalanceStore): void
  readonly walletSessionLifecycle: WalletSessionLifecycle
  provideWalletSessionLifecycle(lifecycle: WalletSessionLifecycle): void
  readonly multichainRuntime: BackgroundMultichainRuntime
  provideMultichainRuntime(runtime: BackgroundMultichainRuntime): void
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T | PromiseLike<T>): void
  reject(error: unknown): void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

function createSlot<T>(label: string): {
  provide(value: T): void
  get(): T
} {
  let value: T | undefined
  let provided = false
  return {
    provide(next) {
      if (provided) throw new Error(`${label} is already initialized`)
      value = next
      provided = true
    },
    get() {
      if (!provided) throw new Error(`${label} is not initialized`)
      return value as T
    }
  }
}

export function createBackgroundContext(): BackgroundContext {
  let restartRequired = false
  const runtimeNetworkReady = createDeferred<Network>()
  const trustedStorageAccessReady = createDeferred<boolean>()
  const multichainStartupReady = createDeferred<void>()
  const networkServicesReady = createDeferred<void>()
  const balanceStore = createSlot<BalanceStore>('Balance store')
  const walletSessionLifecycle = createSlot<WalletSessionLifecycle>('Wallet session')
  const multichainRuntime = createSlot<BackgroundMultichainRuntime>('Multichain runtime')

  return {
    restart: {
      isRequired: () => restartRequired,
      markRequired(required) {
        restartRequired = required
      }
    },
    runtimeNetworkReady: runtimeNetworkReady.promise,
    resolveRuntimeNetworkReady: value => runtimeNetworkReady.resolve(value),
    trustedStorageAccessReady: trustedStorageAccessReady.promise,
    resolveTrustedStorageAccessReady: value => trustedStorageAccessReady.resolve(value),
    multichainStartupReady: multichainStartupReady.promise,
    resolveMultichainStartupReady: () => multichainStartupReady.resolve(),
    rejectMultichainStartupReady: error => multichainStartupReady.reject(error),
    networkServicesReady: networkServicesReady.promise,
    resolveNetworkServicesReady: value => networkServicesReady.resolve(value),
    get balanceStore() {
      return balanceStore.get()
    },
    provideBalanceStore: store => balanceStore.provide(store),
    get walletSessionLifecycle() {
      return walletSessionLifecycle.get()
    },
    provideWalletSessionLifecycle: lifecycle => walletSessionLifecycle.provide(lifecycle),
    get multichainRuntime() {
      return multichainRuntime.get()
    },
    provideMultichainRuntime: runtime => multichainRuntime.provide(runtime)
  }
}
