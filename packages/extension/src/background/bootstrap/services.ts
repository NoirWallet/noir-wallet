import type { BalanceStore } from '@/store/balance/background'
import type { AssetPriceStore } from '@/store/price/background'
import type { ActivityNotifications } from '../activity/activity-notifications'
import type { TaskAuthorizationManager } from '../task/task-authorizations'
import type { CombinedEvmSwap } from '../swap/combined-evm-swap'
import type { GasStationFundingCoordinator } from '../gas-station/gas-station-funding-coordinator'
import type { RheaSwapTransactionMonitor } from '../swap/rhea/rhea-swap-transaction-monitor'
import type { RheaSwapSessionCoordinator } from '../swap/rhea/rhea-swap-session-coordinator'
import type { WalletDAppConnectionCoordinator } from '../dapp/wallet-dapp-connection'
import type { CurrentDAppEvmNetworkCoordinator } from '../dapp/wallet-dapp-evm-networks'
import type { DAppExecutionModeTransitionCoordinator } from '@/core/dapp/dapp-execution-mode'
import type { AutoLockCoordinator } from '../wallet/auto-lock'
import type { WalletCleanupCoordinator } from '../wallet/wallet-cleanup'
import type { createTransportRoutingSettings } from '../settings/transport-routing-settings'
import type { WalletUpgrade } from '../wallet/credential-lifecycle'

export const backgroundServices = {
  balanceStore: undefined as unknown as BalanceStore,
  taskAuthorizations: undefined as unknown as TaskAuthorizationManager,
  activityNotifications: undefined as unknown as ActivityNotifications,
  assetPriceStore: undefined as unknown as Promise<AssetPriceStore>,
  rheaSwapSessions: null as RheaSwapSessionCoordinator | null,
  combinedEvmSwap: undefined as unknown as CombinedEvmSwap,
  gasStationFundingCoordinator: undefined as unknown as GasStationFundingCoordinator,
  rheaSwapTransactionMonitor: null as RheaSwapTransactionMonitor | null,
  walletDAppConnection: undefined as unknown as WalletDAppConnectionCoordinator,
  currentDAppEvmNetworks: undefined as unknown as CurrentDAppEvmNetworkCoordinator,
  dappExecutionModeTransitionCoordinator:
    undefined as unknown as DAppExecutionModeTransitionCoordinator,
  backgroundAutoLock: undefined as unknown as AutoLockCoordinator,
  walletCleanupCoordinator: undefined as unknown as WalletCleanupCoordinator,
  transportRoutingSettings: undefined as unknown as ReturnType<
    typeof createTransportRoutingSettings
  >,
  walletUpgrade: undefined as WalletUpgrade | undefined,
  trustedStorageAccessReady: undefined as unknown as Promise<boolean>,
  walletMetadataReady: undefined as unknown as Promise<unknown>,
  multichainStartupReady: undefined as unknown as Promise<void>,
  backgroundNetworkServicesReady: undefined as unknown as Promise<void>
}
