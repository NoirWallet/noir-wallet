import type { EvmNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import {
  detectedEvmAssetToDefinition,
  userEvmAssetToDefinition,
  type DetectedEvmAssetRecord,
  type UserEvmAssetRecord
} from '@/core/chains/user-assets'
import {
  ChromeDetectedEvmAssetCatalogRepository,
  ChromeUserEvmAssetCatalogRepository,
  EvmTokenDiscoveryClient,
  UserEvmAssetCoordinator,
  createConfiguredEvmRpcClient
} from '@/infrastructure/chains/evm'
import { EvmTokenDiscoverySchedule } from '@/infrastructure/chains/evm/evm-token-discovery-schedule'
import { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import { getCachedBackgroundRheaSwapTokens } from '../swap/rhea/rhea-swap'
import { getPancakeSwapTokenIcon } from '@/services/tokens/pancakeswap'
import { DetectedEvmAssetCoordinator } from '@/services/tokens/detected-evm-asset-coordinator'
import { TokenTradabilityService } from '@/services/tokens/token-tradability'

const tokenDiscoverySchedules = new Map<Network, EvmTokenDiscoverySchedule>()
const tokenTradabilityOptions = { readCatalog: getCachedBackgroundRheaSwapTokens }
export const backgroundTokenTradability = {
  mainnet: new TokenTradabilityService('mainnet', tokenTradabilityOptions),
  testnet: new TokenTradabilityService('testnet', tokenTradabilityOptions)
}

interface BackgroundUserEvmAssetRuntime {
  readonly coordinator: UserEvmAssetCoordinator
  readonly detectedCoordinator: DetectedEvmAssetCoordinator
  readonly visibility: ChromeTokenVisibilityRepository
  readonly records: readonly UserEvmAssetRecord[]
  readonly detectedRecords: readonly DetectedEvmAssetRecord[]
  readonly definitions: readonly AssetDefinitionInput[]
  readonly catalogStatus: 'ready' | 'error'
}

export async function createBackgroundUserEvmAssetRuntime(
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[],
  pools: { clearUserAssetPool(assetId: string): Promise<void> },
  refreshSwapCatalog: () => Promise<void>
): Promise<BackgroundUserEvmAssetRuntime> {
  const chains = createInitialProductChainRegistry(network, customEvmNetworks)
  const bundledAssets = createAssetRegistry(
    chains,
    getBundledInitialProductAssetDefinitions(network, customEvmNetworks)
  )
  const repository = new ChromeUserEvmAssetCatalogRepository(network, chains)
  const detectedRepository = new ChromeDetectedEvmAssetCatalogRepository(network, chains)
  const rpcByChainId = new Map<string, ReturnType<typeof createConfiguredEvmRpcClient>>(
    evmNetworks.map(evmNetwork => [
      evmNetwork.chainId,
      createConfiguredEvmRpcClient(network, evmNetwork)
    ])
  )
  const resolveRpc = (chainId: string) => {
    const rpc = rpcByChainId.get(chainId)
    if (!rpc) throw new Error('The selected EVM network is unavailable')
    return rpc
  }
  const coordinator = new UserEvmAssetCoordinator({
    chains,
    bundledAssets,
    repository,
    clearPoolMapping: assetId => pools.clearUserAssetPool(assetId),
    resolveIconUrl: async assetId =>
      (await detectedRepository.list().catch(() => [])).find(asset => asset.assetId === assetId)
        ?.metadata.iconUrl ?? (await getPancakeSwapTokenIcon(assetId)),
    resolveRpc
  })
  let schedule = tokenDiscoverySchedules.get(network)
  if (!schedule) {
    schedule = new EvmTokenDiscoverySchedule(network)
    tokenDiscoverySchedules.set(network, schedule)
  }
  const tradability = backgroundTokenTradability[network]
  const detectedCoordinator = new DetectedEvmAssetCoordinator({
    chains,
    repository: detectedRepository,
    discovery: new EvmTokenDiscoveryClient({ chains }),
    schedule,
    bundledAssets,
    filterCandidates: candidates =>
      tradability.filter(candidates, { evmNetworks, refreshCatalog: refreshSwapCatalog }),
    resolveIconUrl: getPancakeSwapTokenIcon,
    resolveRpc
  })
  let records: readonly UserEvmAssetRecord[] = Object.freeze([])
  let catalogStatus: BackgroundUserEvmAssetRuntime['catalogStatus'] = 'ready'
  let detectedRecords: readonly DetectedEvmAssetRecord[] = Object.freeze([])
  try {
    records = await coordinator.list()
  } catch {
    catalogStatus = 'error'
  }
  try {
    detectedRecords = await detectedCoordinator.list()
  } catch {
    catalogStatus = 'error'
  }
  if (catalogStatus === 'ready') {
    try {
      records = await coordinator.backfillIcons(
        records,
        new Map(
          detectedRecords.flatMap(record =>
            record.metadata.iconUrl ? [[record.assetId, record.metadata.iconUrl]] : []
          )
        )
      )
    } catch {
      catalogStatus = 'error'
    }
  }
  const manualAssetIds = new Set(records.map(record => record.assetId))
  detectedRecords = Object.freeze(
    detectedRecords.filter(
      record => !manualAssetIds.has(record.assetId) && !bundledAssets.inspect(record.assetId)
    )
  )
  return Object.freeze({
    coordinator,
    detectedCoordinator,
    visibility: new ChromeTokenVisibilityRepository(network),
    records,
    detectedRecords,
    definitions: Object.freeze([
      ...records.map(userEvmAssetToDefinition),
      ...detectedRecords.map(detectedEvmAssetToDefinition)
    ]),
    catalogStatus
  })
}
