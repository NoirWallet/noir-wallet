import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { ChainEndpointSettingsCoordinator } from '../settings/chain-endpoint-settings'
import { EvmDAppNetworkSwitchCoordinator } from '../dapp/evm/evm-dapp-network-switch'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { credentialSession } from '../wallet/credential-session'
import { registerZcashMempool } from '../chains/zcash/zcash-mempool'
import { InFlightRequests, SerialTaskQueue } from '@/lib/async-utils'
import { backgroundState, runtimeNetworkReady } from './runtime-state'
import { backgroundServices } from './services'

export const walletStorageRepository = new IndexedDbStorageV2Repository()
export const confidentialFundingStore = new ChromeConfidentialFundingStore()
export const chainEndpointSettingsCoordinator = new ChainEndpointSettingsCoordinator()
export const evmDAppNetworkSwitchCoordinator = new EvmDAppNetworkSwitchCoordinator()
export const NETWORK_MODE_RESTART_ALARM = 'network-mode-restart'
export const tokenDiscoveryRefreshes = new InFlightRequests<void>()
export const zeroIndexerUpdateQueue = new SerialTaskQueue()
export const evmSigningConformanceClient = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
  ? new EvmMultichainSigningClient({ credentials: credentialSession })
  : null
export const mempool = registerZcashMempool(
  runtimeNetworkReady,
  () => backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending,
  () => backgroundServices.balanceStore.hasVisibleConsumer()
)
export const BALANCE_SYNC_ALARM = 'wallet-balance-sync'
export const BALANCE_SYNC_SCHEDULE_STATE_KEY = 'wallet-balance-sync-schedule'
