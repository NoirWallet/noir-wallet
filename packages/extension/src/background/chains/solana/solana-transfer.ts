import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  ChromeSessionSolanaPendingTransferStore,
  createConfiguredSolanaRpcClient
} from '@/infrastructure/chains/solana'
import { SolanaTransferOrchestrator } from '@/services/chains/solana/solana-transfer-orchestrator'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'

import {
  readActiveNativeAccount,
  type NativeAccountRepository
} from '../native/active-native-account'
import { createSolanaSigner } from '../native/native-signing'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../native/native-transaction-monitor'
import {
  isSelectedTransferScope,
  requireSelectedTransferNetwork
} from '../../account/transfer-account-network-selection'
import {
  BackgroundSolanaTransferController,
  type ActiveSolanaTransferContext
} from './solana-transfer-controller'

export async function loadActiveSolanaTransferContext(
  repository: NativeAccountRepository,
  chainId: string
): Promise<ActiveSolanaTransferContext | null> {
  const active = await readActiveNativeAccount(repository, chainId, 'Solana')
  if (!active) return null
  const { account, chainAccount, keyDomain } = active
  return Object.freeze({
    chainAccount,
    accountIndex: account.accountIndex,
    keyDomainSource: keyDomain.source
  })
}

export function createBackgroundSolanaTransferController(
  protocolAssets: readonly AssetDefinitionInput[] = [],
  endpointSettings?: ChainEndpointSettings
): BackgroundSolanaTransferController {
  const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  const storageRepository = new IndexedDbStorageV2Repository()
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK)
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK),
    ...protocolAssets
  ])
  const scheduleMonitor = () =>
    chrome.alarms.create(SOLANA_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
  const orchestrator = new SolanaTransferOrchestrator({
    chainId: network.chainId,
    repository: new IndexedDbTransactionRepository(),
    pendingStore: new ChromeSessionSolanaPendingTransferStore(),
    signer: createSolanaSigner(),
    rpc: createConfiguredSolanaRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl }),
    assets,
    canBroadcastSigned: scope => isSelectedTransferScope(storageRepository, scope, 'solana'),
    onPendingBroadcast: scheduleMonitor,
    onMonitoringRequired: scheduleMonitor
  })
  return new BackgroundSolanaTransferController({
    orchestrator,
    loadActiveContext: async () =>
      requireSelectedTransferNetwork(
        await loadActiveSolanaTransferContext(storageRepository, network.chainId),
        'solana'
      )
  })
}

export { BackgroundSolanaTransferController } from './solana-transfer-controller'
export type {
  ActiveSolanaTransferContext,
  BackgroundSolanaTransferControllerOptions,
  BackgroundSolanaTransferReview
} from './solana-transfer-controller'
