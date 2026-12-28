import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  findBuiltinEvmNetworkConfig,
  getEvmNetworkConfig,
  type EvmNetworkConfig
} from '@/config/networks'
import {
  createInitialProductChainRegistry,
  parseChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ChromeSessionEvmPendingTransferStore,
  createConfiguredEvmRpcClient,
  loadActiveEvmPortfolioContext
} from '@/infrastructure/chains/evm'
import {
  EvmTransferOrchestrator,
  type EvmTransferOrchestratorOptions
} from '@/services/chains/evm/evm-transfer-orchestrator'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { credentialSession } from '../../wallet/credential-session'
import { createEvmTransferSigning } from './evm-signing'
import { EVM_TRANSACTION_MONITOR_ALARM } from './evm-transaction-monitor'
import { NEAR_INTENTS_TRANSACTION_MONITOR_ALARM } from '../../swap/near-intents-transaction-monitor'
import {
  BackgroundEvmTransferController,
  type BackgroundEvmTransferControllerOptions
} from './evm-transfer-controller'
import { BackgroundEvmTransferRouter } from './evm-transfer-router'
import { recordRheaSwapGraphBroadcast } from '../../swap/rhea/rhea-swap'
import { readEvmTokenAllowance } from '@/infrastructure/chains/evm/evm-token-allowance'
import { createBackgroundEvmTransferAssetRegistry } from './evm-transfer-assets'
import { requireSelectedTransferNetwork } from '../../account/transfer-account-network-selection'

export { BackgroundEvmTransferController } from './evm-transfer-controller'
export { BackgroundEvmTransferRouter } from './evm-transfer-router'
export type {
  BackgroundEvmExternalSigningRequest,
  BackgroundEvmTransferControllerOptions,
  BackgroundEvmTransferReview
} from './evm-transfer-controller'
export type {
  BackgroundEvmTransferRouteController,
  BackgroundEvmTransferRouterOptions
} from './evm-transfer-router'

export interface BackgroundEvmTransferRuntime {
  readonly router: BackgroundEvmTransferRouter | null
  readonly activeController: BackgroundEvmTransferController | null
  readonly controllers: ReadonlyMap<string, BackgroundEvmTransferController>
}

export function createBackgroundEvmTransferOrchestrator(
  network: EvmNetworkConfig = getEvmNetworkConfig(DEFAULT_NETWORK),
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  assertSpeedUpAllowed?: EvmTransferOrchestratorOptions['assertSpeedUpAllowed']
): EvmTransferOrchestrator {
  const assets = createBackgroundEvmTransferAssetRegistry(network, userEvmAssets)
  const scheduleMonitor = async () => {
    const existing = await chrome.alarms.get(EVM_TRANSACTION_MONITOR_ALARM)
    await Promise.all([
      existing
        ? Promise.resolve()
        : chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 }),
      chrome.alarms.create(NEAR_INTENTS_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
    ])
  }
  return new EvmTransferOrchestrator({
    repository: new IndexedDbTransactionRepository(),
    pendingStore: new ChromeSessionEvmPendingTransferStore(),
    signer: new EvmMultichainSigningClient({ credentials: credentialSession }),
    rpc: createConfiguredEvmRpcClient(DEFAULT_NETWORK, network),
    assets,
    networkMode: DEFAULT_NETWORK,
    assertSpeedUpAllowed,
    onPendingBroadcast: scheduleMonitor,
    onBroadcastAccepted: recordRheaSwapGraphBroadcast,
    onMonitoringRequired: scheduleMonitor
  })
}

export function hasBackgroundEvmTransferCapability(
  network: EvmNetworkConfig = getEvmNetworkConfig(DEFAULT_NETWORK)
): boolean {
  const additional = findBuiltinEvmNetworkConfig(DEFAULT_NETWORK, network.chainId) ? [] : [network]
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, additional)
  const chain = chains.resolve(network.chainId)
  return (
    chain.capabilities.transaction.status === 'available' &&
    chain.capabilities.transaction.actions.includes('native-transfer') &&
    chain.capabilities.transaction.actions.includes('token-transfer')
  )
}

export function createBackgroundEvmTransferController(
  network: EvmNetworkConfig = getEvmNetworkConfig(DEFAULT_NETWORK),
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  validateRheaSwapQuote?: BackgroundEvmTransferControllerOptions['validateRheaSwapQuote'],
  assertSpeedUpAllowed?: EvmTransferOrchestratorOptions['assertSpeedUpAllowed']
): BackgroundEvmTransferController {
  const storageRepository = new IndexedDbStorageV2Repository()
  const allowanceRpc = createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
  return new BackgroundEvmTransferController({
    validateRheaSwapQuote,
    ...createEvmTransferSigning(storageRepository),
    orchestrator: createBackgroundEvmTransferOrchestrator(
      network,
      userEvmAssets,
      assertSpeedUpAllowed
    ),
    readTokenAllowance: (token, owner, spender) =>
      readEvmTokenAllowance(allowanceRpc, token, owner, spender),
    loadActiveContext: async () =>
      requireSelectedTransferNetwork(
        await loadActiveEvmPortfolioContext(storageRepository, network.chainId),
        'evm'
      )
  })
}

export function createBackgroundEvmTransferRuntime(
  networks: readonly EvmNetworkConfig[],
  activeNetwork: EvmNetworkConfig,
  userEvmAssets: readonly AssetDefinitionInput[] = [],
  validateRheaSwapQuote?: BackgroundEvmTransferControllerOptions['validateRheaSwapQuote'],
  assertSpeedUpAllowed?: EvmTransferOrchestratorOptions['assertSpeedUpAllowed']
): BackgroundEvmTransferRuntime {
  const capableNetworks = networks.filter(hasBackgroundEvmTransferCapability)
  const controllers = new Map(
    capableNetworks.map(
      network =>
        [
          parseChainId(network.chainId).id,
          createBackgroundEvmTransferController(
            network,
            userEvmAssets,
            validateRheaSwapQuote,
            assertSpeedUpAllowed
          )
        ] as const
    )
  )
  if (controllers.size !== capableNetworks.length) {
    throw new Error('Duplicate EVM transfer network')
  }
  const activeController = controllers.get(parseChainId(activeNetwork.chainId).id) ?? null
  return Object.freeze({
    controllers,
    router:
      controllers.size === 0
        ? null
        : new BackgroundEvmTransferRouter({
            controllers,
            pendingStore: new ChromeSessionEvmPendingTransferStore(),
            transactions: new IndexedDbTransactionRepository()
          }),
    activeController
  })
}
