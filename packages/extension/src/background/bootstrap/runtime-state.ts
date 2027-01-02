import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { IntentsProtocolAssetPriceMapping } from '@/core/prices/asset-market-mappings'
import type { createBackgroundActivityCoordinator } from '../activity/activity'
import type { createBackgroundAccountNetworksCoordinator } from '../account/account-networks'
import type { createBackgroundAdditionalReceiveTargetsCoordinator } from '../account/receive-targets'
import type { BackgroundNearIntentsTransactionMonitor } from '../swap/near-intents-transaction-monitor'
import type { createRheaSwapActions } from '../swap/rhea/rhea-swap-actions'
import type { ConfidentialFundingCoordinator } from '../confidential/confidential-funding-coordinator'
import type { createBackgroundWorkbenchDAppHandler } from '../dapp/workbench/workbench-dapp'
import type { BackgroundMultichainSessionDAppHandler } from '../dapp/multichain-session-dapp-handler'
import type { TaskFundingLoopService } from '../task/task-funding-loop'
import { initializeRuntimeNetwork } from '@/infrastructure/chains/runtime-network'

export const runtimeNetworkReady = initializeRuntimeNetwork()

export const backgroundState = {
  nearIntentsTransactionMonitor: null as BackgroundNearIntentsTransactionMonitor | null,
  activityCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundActivityCoordinator
  >,
  swapActions: null as ReturnType<typeof createRheaSwapActions> | null,
  additionalReceiveTargetsCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundAdditionalReceiveTargetsCoordinator
  >,
  accountNetworksCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundAccountNetworksCoordinator
  >,
  confidentialFundingCoordinator: null as ConfidentialFundingCoordinator | null,
  intentsProtocolAssets: Object.freeze([]) as readonly AssetDefinitionInput[],
  intentsFullCatalogTokens: Object.freeze([]) as readonly SwapToken[],
  intentsProtocolAssetIds: Object.freeze([]) as readonly string[],
  intentsProtocolPriceMappings: Object.freeze([]) as readonly IntentsProtocolAssetPriceMapping[],
  intentsProtocolAssetRefresh: null as Promise<void> | null,
  intentsProtocolCatalogKey: '',
  workbenchDAppHandler: null as ReturnType<typeof createBackgroundWorkbenchDAppHandler> | null,
  taskFundingLoopService: null as TaskFundingLoopService | null,
  multichainSessionDAppHandler: null as BackgroundMultichainSessionDAppHandler | null,
  networkRestartRequired: false,
  walletLockCleanupPending: false,
  multichainRuntimeKey: '',
  multichainRuntimeReady: runtimeNetworkReady.then(() => undefined) as Promise<void>,
  backgroundInitializationPromise: null as Promise<void> | null,
  appliedZcashRpcPoolKey: undefined as string | undefined,
  zeroIndexerRuntimePending: false,
  backgroundSessionRestore: null as Promise<boolean> | null,
  walletSessionTransition: Promise.resolve() as Promise<void>,
  zcashRecoveryScopeVersion: 0
}
