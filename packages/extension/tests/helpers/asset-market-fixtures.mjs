import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../src/core/chains/registry/index.ts'
import { getIntentsProtocolAssetMappings } from '../../src/config/intents-asset-ids.ts'
import { getAssetPriceSourceMappings } from '../../src/services/market/asset-price-mappings.ts'
import { getAssetMarketChangeSourceMappings } from '../../src/services/market/asset-market-source-mappings.ts'

function mappings(network, resolve) {
  const chains = createInitialProductChainRegistry(network)
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions(network))
  return { assets, mappings: resolve(network, assets) }
}
export const createPriceMappings = (network = 'mainnet') =>
  mappings(network, getAssetPriceSourceMappings)
export const createProtocolMappings = (network = 'mainnet') =>
  mappings(network, getIntentsProtocolAssetMappings)
export const createMarketMappings = (network = 'mainnet') =>
  mappings(network, getAssetMarketChangeSourceMappings)
