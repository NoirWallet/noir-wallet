import type { AssetPriceReadModel } from '@/core/prices'
import type { AccountScope } from '@/core/wallet/account-scope'
import type { BalanceStore } from '@/store/balance/background'
import type { createCrossChainMonitorRuntime } from '../../swap/cross-chain-monitor-runtime'
import type { ChainEndpointSettingsCoordinator } from '../../network/shared/chain-endpoint-settings'
import type { BackgroundMultichainRuntime } from '../../network/shared/multichain-runtime'
import type { WalletSessionLifecycle } from '../../wallet/session/session-lifecycle'
import type { createBackgroundActivityCoordinator } from '../activity'

export interface ActivityMessageHandlerDeps {
  readonly getCoordinator: () => ReturnType<typeof createBackgroundActivityCoordinator>
  readonly readPrices: () => Promise<AssetPriceReadModel>
  readonly readPortfolio: BalanceStore['readCachedActive']
  readonly chainEndpointSettingsCoordinator: Pick<ChainEndpointSettingsCoordinator, 'read'>
  readonly crossChainMonitors: Pick<
    ReturnType<typeof createCrossChainMonitorRuntime>,
    'recheckPending'
  >
  readonly getZcashAccountScopes: () => readonly AccountScope[]
  readonly multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    | 'evmTransferRouter'
    | 'evmTransactionMonitor'
    | 'solanaTransactionMonitor'
    | 'nearTransactionMonitor'
    | 'nearIntentsTransactionMonitor'
  >
  readonly multichainStartupReady: Promise<void>
  readonly getNetworkRestartRequired: () => boolean
  readonly walletSessionLifecycle: Pick<WalletSessionLifecycle, 'isLockCleanupPending'>
}
