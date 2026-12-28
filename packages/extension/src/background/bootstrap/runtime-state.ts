import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { IntentsProtocolAssetPriceMapping } from '@/core/prices/asset-market-mappings'
import type { UserEvmAssetCoordinator } from '@/infrastructure/chains/evm'
import type { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import type { DetectedEvmAssetCoordinator } from '@/services/tokens/detected-evm-asset-coordinator'
import type { createBackgroundActivityCoordinator } from '../activity/activity'
import type { createBackgroundAccountNetworksCoordinator } from '../account/account-networks'
import type { createBackgroundAdditionalReceiveTargetsCoordinator } from '../account/receive-targets'
import type { BackgroundBitcoinTransactionMonitor } from '../chains/bitcoin/bitcoin-transaction-monitor'
import type { createBackgroundBitcoinTransferController } from '../chains/bitcoin/bitcoin-transfer'
import type { createBackgroundEvmDAppHandler } from '../dapp/evm/evm-dapp'
import type { EvmDAppOriginRuntime } from '../dapp/evm/evm-dapp-origin-runtime'
import type { BackgroundEvmTransactionMonitor } from '../chains/evm/evm-transaction-monitor'
import type {
  BackgroundEvmTransferRouter,
  createBackgroundEvmTransferRuntime
} from '../chains/evm/evm-transfer'
import type { createBackgroundEvmPortfolioCoordinator } from '../portfolio/evm-portfolio'
import type { createBackgroundNativeTransactionMonitor } from '../chains/native/native-transaction-monitor'
import type { createBackgroundNearDAppHandler } from '../dapp/near/near-dapp'
import type { createBackgroundNearTransferController } from '../chains/near/near-transfer'
import type { createBackgroundSolanaDAppHandler } from '../dapp/solana/solana-dapp'
import type { createBackgroundSolanaTransferController } from '../chains/solana/solana-transfer'
import type { BackgroundNearIntentsTransactionMonitor } from '../swap/near-intents-transaction-monitor'
import type { createRheaSwapActions } from '../swap/rhea/rhea-swap-actions'
import type { ConfidentialFundingCoordinator } from '../confidential/confidential-funding-coordinator'
import type { createBackgroundBitcoinDAppHandler } from '../dapp/bitcoin/bitcoin-dapp'
import type { createBackgroundWorkbenchDAppHandler } from '../dapp/workbench/workbench-dapp'
import type { BackgroundMultichainSessionDAppHandler } from '../dapp/multichain-session-dapp-handler'
import type { TaskFundingLoopService } from '../task/task-funding-loop'
import { initializeRuntimeNetwork } from '@/infrastructure/chains/runtime-network'

type NativeTransactionMonitor = ReturnType<typeof createBackgroundNativeTransactionMonitor>

export const runtimeNetworkReady = initializeRuntimeNetwork()

export const backgroundState = {
  evmTransactionMonitor: null as BackgroundEvmTransactionMonitor | null,
  bitcoinTransactionMonitor: null as BackgroundBitcoinTransactionMonitor | null,
  nearIntentsTransactionMonitor: null as BackgroundNearIntentsTransactionMonitor | null,
  solanaTransactionMonitor: null as NativeTransactionMonitor | null,
  nearTransactionMonitor: null as NativeTransactionMonitor | null,
  evmPortfolioConformanceCoordinator: null as ReturnType<
    typeof createBackgroundEvmPortfolioCoordinator
  > | null,
  activityCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundActivityCoordinator
  >,
  swapActions: null as ReturnType<typeof createRheaSwapActions> | null,
  userEvmAssetCoordinator: null as UserEvmAssetCoordinator | null,
  detectedEvmAssetCoordinator: null as DetectedEvmAssetCoordinator | null,
  tokenVisibility: null as ChromeTokenVisibilityRepository | null,
  userEvmAssetRecords: Object.freeze([]) as readonly UserEvmAssetRecord[],
  detectedEvmAssetRecords: Object.freeze([]) as readonly DetectedEvmAssetRecord[],
  additionalReceiveTargetsCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundAdditionalReceiveTargetsCoordinator
  >,
  accountNetworksCoordinator: undefined as unknown as ReturnType<
    typeof createBackgroundAccountNetworksCoordinator
  >,
  evmTransferController: null as ReturnType<
    typeof createBackgroundEvmTransferRuntime
  >['activeController'],
  evmTransferRouter: null as BackgroundEvmTransferRouter | null,
  confidentialFundingCoordinator: null as ConfidentialFundingCoordinator | null,
  bitcoinTransferController: null as ReturnType<
    typeof createBackgroundBitcoinTransferController
  > | null,
  solanaTransferController: null as ReturnType<
    typeof createBackgroundSolanaTransferController
  > | null,
  nearTransferController: null as ReturnType<typeof createBackgroundNearTransferController> | null,
  intentsProtocolAssets: Object.freeze([]) as readonly AssetDefinitionInput[],
  intentsFullCatalogTokens: Object.freeze([]) as readonly SwapToken[],
  intentsProtocolAssetIds: Object.freeze([]) as readonly string[],
  intentsProtocolPriceMappings: Object.freeze([]) as readonly IntentsProtocolAssetPriceMapping[],
  intentsProtocolAssetRefresh: null as Promise<void> | null,
  intentsProtocolCatalogKey: '',
  evmDAppHandler: undefined as unknown as ReturnType<typeof createBackgroundEvmDAppHandler>,
  evmDAppOrigins: undefined as unknown as EvmDAppOriginRuntime,
  bitcoinDAppHandler: undefined as unknown as ReturnType<typeof createBackgroundBitcoinDAppHandler>,
  solanaDAppHandler: null as ReturnType<typeof createBackgroundSolanaDAppHandler> | null,
  workbenchDAppHandler: null as ReturnType<typeof createBackgroundWorkbenchDAppHandler> | null,
  taskFundingLoopService: null as TaskFundingLoopService | null,
  nearDAppHandler: null as ReturnType<typeof createBackgroundNearDAppHandler> | null,
  multichainSessionDAppHandler: null as BackgroundMultichainSessionDAppHandler | null,
  networkRestartRequired: false,
  walletLockCleanupPending: false,
  multichainRuntimeKey: '',
  currentDAppEvmRuntimeGeneration: crypto.randomUUID(),
  multichainRuntimeReady: runtimeNetworkReady.then(() => undefined) as Promise<void>,
  backgroundInitializationPromise: null as Promise<void> | null,
  appliedZcashRpcPoolKey: undefined as string | undefined,
  zeroIndexerRuntimePending: false,
  backgroundSessionRestore: null as Promise<boolean> | null,
  walletSessionTransition: Promise.resolve() as Promise<void>,
  zcashRecoveryScopeVersion: 0
}
