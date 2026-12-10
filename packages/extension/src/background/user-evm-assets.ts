import type { EvmNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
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
import { getCachedBackgroundRheaSwapTokens } from './rhea-swap'
import { DetectedEvmAssetCoordinator } from '@/services/tokens/detected-evm-asset-coordinator'
import { TokenTradabilityService } from '@/services/tokens/token-tradability'
import type { AssetPriceStore } from '@/store/price/background'

const tokenDiscoverySchedule = new EvmTokenDiscoverySchedule(DEFAULT_NETWORK)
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
  evmNetworks: readonly EvmNetworkConfig[],
  customEvmNetworks: readonly EvmNetworkConfig[],
  prices: Pick<AssetPriceStore, 'clearUserAssetPool' | 'getTokenIcon'>,
  refreshSwapCatalog: () => Promise<void>
): Promise<BackgroundUserEvmAssetRuntime> {
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
  const bundledAssets = createAssetRegistry(
    chains,
    getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, customEvmNetworks)
  )
  const repository = new ChromeUserEvmAssetCatalogRepository(DEFAULT_NETWORK, chains)
  const detectedRepository = new ChromeDetectedEvmAssetCatalogRepository(DEFAULT_NETWORK, chains)
  const rpcByChainId = new Map<string, ReturnType<typeof createConfiguredEvmRpcClient>>(
    evmNetworks.map(network => [
      network.chainId,
      createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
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
    clearPoolMapping: assetId => prices.clearUserAssetPool(assetId),
    resolveIconUrl: async assetId =>
      (await detectedRepository.list().catch(() => [])).find(asset => asset.assetId === assetId)
        ?.metadata.iconUrl ?? (await prices.getTokenIcon(assetId)),
    resolveRpc
  })
  const tradability = backgroundTokenTradability[DEFAULT_NETWORK]
  const detectedCoordinator = new DetectedEvmAssetCoordinator({
    chains,
    repository: detectedRepository,
    discovery: new EvmTokenDiscoveryClient({ chains }),
    schedule: tokenDiscoverySchedule,
    bundledAssets,
    filterCandidates: candidates =>
      tradability.filter(candidates, { evmNetworks, refreshCatalog: refreshSwapCatalog }),
    resolveIconUrl: assetId => prices.getTokenIcon(assetId),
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
    visibility: new ChromeTokenVisibilityRepository(DEFAULT_NETWORK),
    records,
    detectedRecords,
    definitions: Object.freeze([
      ...records.map(userEvmAssetToDefinition),
      ...detectedRecords.map(detectedEvmAssetToDefinition)
    ]),
    catalogStatus
  })
}
