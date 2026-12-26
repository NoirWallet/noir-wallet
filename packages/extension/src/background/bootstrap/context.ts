import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { ChromeConfidentialFundingStore } from '../confidential/confidential-funding-store'
import { ChainEndpointSettingsCoordinator } from '../settings/chain-endpoint-settings'
import { EvmDAppNetworkSwitchCoordinator } from '../dapp/evm/evm-dapp-network-switch'
import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { ChromeSessionEvmPendingTransferStore } from '@/infrastructure/chains/evm'
import { ChromeSessionBitcoinPendingTransferStore } from '@/infrastructure/chains/bitcoin'
import { ChromeSessionSolanaPendingTransferStore } from '@/infrastructure/chains/solana'
import { ChromeSessionNearPendingTransferStore } from '@/infrastructure/chains/near'
import { credentialSession } from '../wallet/credential-session'
import { registerZcashMempool } from '../chains/zcash/zcash-mempool'
import { InFlightRequests, SerialTaskQueue } from '@/lib/async-utils'
import { backgroundState, runtimeNetworkReady } from './runtime-state'

export const walletStorageRepository = new IndexedDbStorageV2Repository()
export const confidentialFundingStore = new ChromeConfidentialFundingStore()
export const chainEndpointSettingsCoordinator = new ChainEndpointSettingsCoordinator()
export const evmDAppNetworkSwitchCoordinator = new EvmDAppNetworkSwitchCoordinator()
export const networkSwitchBitcoinDerivation = new BitcoinMultichainDerivationClient({
  credentials: credentialSession
})
export const accountNetworksPeaDerivation = new EvmMultichainSigningClient({
  credentials: credentialSession
})
export const networkSwitchEvmPending = new ChromeSessionEvmPendingTransferStore()
export const networkSwitchBitcoinPending = new ChromeSessionBitcoinPendingTransferStore()
export const networkSwitchSolanaPending = new ChromeSessionSolanaPendingTransferStore()
export const networkSwitchNearPending = new ChromeSessionNearPendingTransferStore()
export const NETWORK_MODE_RESTART_ALARM = 'network-mode-restart'
export const tokenDiscoveryRefreshes = new InFlightRequests<void>()
export const zeroIndexerUpdateQueue = new SerialTaskQueue()
export const evmSigningConformanceClient = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
  ? new EvmMultichainSigningClient({ credentials: credentialSession })
  : null
export const mempool = registerZcashMempool(
  runtimeNetworkReady,
  () => backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
)
export const BALANCE_SYNC_ALARM = 'wallet-balance-sync'
export const BALANCE_SYNC_SCHEDULE_STATE_KEY = 'wallet-balance-sync-schedule'
