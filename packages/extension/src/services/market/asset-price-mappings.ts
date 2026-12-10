import { MARKET_ASSETS } from '@/config/asset-market-assets'
import { EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID, INTENTS_ASSET_IDS } from '@/config/intents-asset-ids'
import { getEvmNetworkConfigs } from '@/config/networks'
import type { AssetRegistry, AssetRegistryEntry } from '@/core/chains/registry/asset-registry'
import {
  getAssetMarketMappings,
  type AssetMarketMapping
} from '@/core/prices/asset-market-identity'
import type { MarketAssetId } from '@/core/prices/market-asset'
import type { Network } from '@/types'

export interface AssetPriceSourceMapping extends AssetMarketMapping {
  readonly sourceAssetId: string
  readonly fallbackSourceAssetId?: string
}

const PRICE_SOURCE_BY_MARKET_ASSET: Readonly<Record<MarketAssetId, string>> = Object.freeze({
  [MARKET_ASSETS.zec]: INTENTS_ASSET_IDS.zec,
  [MARKET_ASSETS.eth]: INTENTS_ASSET_IDS.eth,
  [MARKET_ASSETS.usdc]: INTENTS_ASSET_IDS.usdc,
  [MARKET_ASSETS.usdt]: INTENTS_ASSET_IDS.usdt,
  [MARKET_ASSETS.weth]: INTENTS_ASSET_IDS.weth,
  [MARKET_ASSETS.bnb]: INTENTS_ASSET_IDS.bnb,
  [MARKET_ASSETS.pol]: INTENTS_ASSET_IDS.pol,
  [MARKET_ASSETS.avax]: INTENTS_ASSET_IDS.avax,
  [MARKET_ASSETS.mon]: INTENTS_ASSET_IDS.mon,
  [MARKET_ASSETS.xdai]: INTENTS_ASSET_IDS.xdai,
  [MARKET_ASSETS.xpl]: INTENTS_ASSET_IDS.xpl,
  [MARKET_ASSETS.okb]: INTENTS_ASSET_IDS.okb,
  [MARKET_ASSETS.bera]: INTENTS_ASSET_IDS.bera,
  [MARKET_ASSETS.btc]: INTENTS_ASSET_IDS.btc,
  [MARKET_ASSETS.sol]: INTENTS_ASSET_IDS.sol,
  [MARKET_ASSETS.near]: INTENTS_ASSET_IDS.near
})

const BUNDLED_ERC20_PRICES: Readonly<
  Record<string, { marketAssetId: MarketAssetId; sourceAssetId: string }>
> = {
  'eip155:1:USDT': {
    marketAssetId: MARKET_ASSETS.usdt,
    sourceAssetId: INTENTS_ASSET_IDS.usdt
  },
  'eip155:56:USDC': {
    marketAssetId: MARKET_ASSETS.usdc,
    sourceAssetId: EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID['eip155:56']!
  },
  'eip155:56:USDT': {
    marketAssetId: MARKET_ASSETS.usdt,
    sourceAssetId: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near'
  },
  'eip155:137:WETH': {
    marketAssetId: MARKET_ASSETS.weth,
    sourceAssetId: 'nep141:pol-0x7ceb23fd6bc0add59e62ac25578270cff1b9f619.omdep.near'
  }
}

function getBundledMarketPriceFallback(
  marketAssetId: MarketAssetId,
  sourceAssetId: string
): string | undefined {
  const alternate =
    marketAssetId === MARKET_ASSETS.usdc
      ? BUNDLED_ERC20_PRICES['eip155:56:USDC']?.sourceAssetId
      : marketAssetId === MARKET_ASSETS.usdt
        ? BUNDLED_ERC20_PRICES['eip155:56:USDT']?.sourceAssetId
        : undefined
  const canonical = PRICE_SOURCE_BY_MARKET_ASSET[marketAssetId]
  return canonical === sourceAssetId ? alternate : canonical
}

function marketPriceMapping(
  mapping: AssetMarketMapping,
  sourceAssetId: string,
  network: Network
): AssetPriceSourceMapping {
  const fallbackSourceAssetId =
    network === 'mainnet'
      ? getBundledMarketPriceFallback(mapping.marketAssetId, sourceAssetId)
      : undefined
  return Object.freeze({
    ...mapping,
    sourceAssetId,
    ...(fallbackSourceAssetId ? { fallbackSourceAssetId } : {})
  })
}

function getBundledAssetPriceSourceMappings(
  network: Network,
  assets: AssetRegistry
): readonly AssetPriceSourceMapping[] {
  const mappings = getAssetMarketMappings(network, assets).map(mapping =>
    marketPriceMapping(mapping, PRICE_SOURCE_BY_MARKET_ASSET[mapping.marketAssetId]!, network)
  )
  if (network !== 'mainnet') return Object.freeze(mappings)
  const mappedIds = new Set(mappings.map(mapping => mapping.assetId))
  const registeredAssets = new Map<string, AssetRegistryEntry>(
    assets.list().map(entry => [entry.asset.id, entry])
  )
  const bundledTokens = getEvmNetworkConfigs(network).flatMap(evm =>
    (evm.bundledErc20Assets ?? []).flatMap(({ symbol, contract }) => {
      const assetId = `${evm.chainId}/erc20:${contract.toLowerCase()}`
      const asset = registeredAssets.get(assetId)
      const price = BUNDLED_ERC20_PRICES[`${evm.chainId}:${symbol}`]
      if (!price || asset?.source !== 'bundled' || mappedIds.has(assetId)) return []
      return [
        marketPriceMapping(
          { assetId: asset.asset.id, marketAssetId: price.marketAssetId },
          price.sourceAssetId,
          network
        )
      ]
    })
  )
  return Object.freeze([...mappings, ...bundledTokens])
}

export function getAssetPriceSourceMappings(
  network: Network,
  assets: AssetRegistry,
  protocolPriceMappings: readonly Pick<
    AssetPriceSourceMapping,
    'assetId' | 'marketAssetId' | 'sourceAssetId'
  >[] = []
): readonly AssetPriceSourceMapping[] {
  const bundledMappings = getBundledAssetPriceSourceMappings(network, assets)
  if (protocolPriceMappings.length === 0) return bundledMappings

  const registeredAssetIds = new Set<string>(assets.list().map(entry => entry.asset.id))
  const mappings = new Map(bundledMappings.map(mapping => [mapping.assetId, mapping]))
  for (const mapping of protocolPriceMappings) {
    if (!registeredAssetIds.has(mapping.assetId)) continue
    const bundled = mappings.get(mapping.assetId)
    mappings.set(
      mapping.assetId,
      bundled
        ? marketPriceMapping(
            { ...mapping, marketAssetId: bundled.marketAssetId },
            mapping.sourceAssetId,
            network
          )
        : mapping
    )
  }
  return Object.freeze([...mappings.values()])
}
