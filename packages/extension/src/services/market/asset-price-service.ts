import Big from 'big.js'
import {
  ASSET_MARKET_CHANGE_SOURCES,
  ASSET_PRICE_QUOTE_SOURCES,
  ASSET_PRICE_SOURCE,
  type AssetPriceReadModel
} from '@/core/prices'
import type { DexScreenerMarketChangeService } from './dex-screener-market-change-service'
import type { MarketChangeReadModel } from './market-change-cache'
import type { DefiLlamaMarketChangeService } from './defi-llama-market-change-service'
import type { OneClickAssetPriceService } from './one-click-asset-price-service'
import type { UserAssetDexPriceService } from './user-asset-dex-price-service'

const MAXIMUM_MARKET_PRICE_DIVERGENCE = new Big('0.05')

export function mergeAssetMarketChanges(
  prices: AssetPriceReadModel,
  market: MarketChangeReadModel
): AssetPriceReadModel {
  const expectedAssetIds = [
    ...new Set([
      ...prices.quotes.map(quote => quote.assetId),
      ...prices.missingAssetIds,
      ...market.quotes.map(quote => quote.assetId),
      ...market.missingAssetIds
    ])
  ]
  const priceByAsset = new Map(prices.quotes.map(quote => [quote.assetId, quote]))
  const changes = new Map(market.quotes.map(quote => [quote.assetId, quote]))
  const quotes = expectedAssetIds.flatMap(assetId => {
    const quote = priceByAsset.get(assetId)
    const change = changes.get(assetId)
    if (!change) return quote ? [quote] : []
    const price = quote ? new Big(quote.priceUsd) : null
    const observedPrice = new Big(change.observedPriceUsd)
    const agreesWithOneClick =
      price === null ||
      observedPrice.minus(price).abs().div(price).lte(MAXIMUM_MARKET_PRICE_DIVERGENCE)
    if (change.freshness === 'fresh' && agreesWithOneClick) {
      return [
        Object.freeze({
          assetId,
          source: ASSET_PRICE_QUOTE_SOURCES.dexScreener,
          priceUsd: change.observedPriceUsd,
          sourceUpdatedAt: change.fetchedAt,
          fetchedAt: change.fetchedAt,
          freshness: 'fresh' as const,
          marketChange: Object.freeze({
            source: ASSET_MARKET_CHANGE_SOURCES.dexScreener,
            percent24h: change.percent24h,
            fetchedAt: change.fetchedAt,
            freshness: change.freshness
          })
        })
      ]
    }
    if (!quote) return []
    if (!agreesWithOneClick) return [quote]
    return [
      Object.freeze({
        ...quote,
        marketChange: Object.freeze({
          source: ASSET_MARKET_CHANGE_SOURCES.dexScreener,
          percent24h: change.percent24h,
          fetchedAt: change.fetchedAt,
          freshness: change.freshness
        })
      })
    ]
  })
  const quotedAssetIds = new Set(quotes.map(quote => quote.assetId))
  const missingAssetIds = expectedAssetIds.filter(assetId => !quotedAssetIds.has(assetId))
  const status =
    quotes.length === 0
      ? ('error' as const)
      : missingAssetIds.length > 0 || quotes.some(quote => quote.freshness === 'stale')
        ? ('partial' as const)
        : ('ready' as const)
  return Object.freeze({
    source: prices.source,
    status,
    fetchedAt: Math.max(prices.fetchedAt, market.fetchedAt),
    quotes: Object.freeze(quotes),
    missingAssetIds: Object.freeze(missingAssetIds)
  })
}

export function mergeAssetPriceModels(
  primary: AssetPriceReadModel,
  additional: AssetPriceReadModel
): AssetPriceReadModel {
  const quotes = Object.freeze([...primary.quotes, ...additional.quotes])
  if (new Set(quotes.map(quote => quote.assetId)).size !== quotes.length) {
    throw new Error('Asset price sources returned duplicate AssetIds')
  }
  const quoted = new Set(quotes.map(quote => quote.assetId))
  const missingAssetIds = Object.freeze(
    [...new Set([...primary.missingAssetIds, ...additional.missingAssetIds])].filter(
      assetId => !quoted.has(assetId)
    )
  )
  return Object.freeze({
    source: primary.source,
    status:
      quotes.length === 0
        ? 'error'
        : missingAssetIds.length > 0 || quotes.some(quote => quote.freshness === 'stale')
          ? 'partial'
          : 'ready',
    fetchedAt: Math.max(primary.fetchedAt, additional.fetchedAt),
    quotes,
    missingAssetIds
  })
}

export function mergeDefiLlamaMarketChanges(
  prices: AssetPriceReadModel,
  market: MarketChangeReadModel
): AssetPriceReadModel {
  const changes = new Map(market.quotes.map(quote => [quote.assetId, quote]))
  const quotes = Object.freeze(
    prices.quotes.map(quote => {
      if (quote.marketChange) return quote
      const change = changes.get(quote.assetId)
      if (!change) return quote
      const price = new Big(quote.priceUsd)
      const observedPrice = new Big(change.observedPriceUsd)
      if (observedPrice.minus(price).abs().div(price).gt(MAXIMUM_MARKET_PRICE_DIVERGENCE)) {
        return quote
      }
      return Object.freeze({
        ...quote,
        marketChange: Object.freeze({
          source: ASSET_MARKET_CHANGE_SOURCES.defiLlama,
          percent24h: change.percent24h,
          fetchedAt: change.fetchedAt,
          freshness: change.freshness
        })
      })
    })
  )
  return Object.freeze({
    ...prices,
    fetchedAt: Math.max(prices.fetchedAt, market.fetchedAt),
    quotes
  })
}

export class BackgroundAssetPriceService {
  constructor(
    private readonly prices: OneClickAssetPriceService,
    private readonly market: DexScreenerMarketChangeService,
    private readonly defiLlamaMarket?: DefiLlamaMarketChangeService,
    private readonly userAssets?: UserAssetDexPriceService
  ) {}

  readCached(): Promise<AssetPriceReadModel> {
    return this.load(false)
  }

  refresh(assetId?: string): Promise<AssetPriceReadModel> {
    return this.load(true, assetId)
  }

  private async load(refresh: boolean, assetId?: string): Promise<AssetPriceReadModel> {
    const targetedUserAsset = assetId !== undefined && this.userAssets?.hasAsset(assetId)
    const refreshBundled = refresh && !targetedUserAsset
    const refreshUser = refresh && (assetId === undefined || targetedUserAsset)
    const [priceResult, dexResult, changeResult, userResult] = await Promise.allSettled([
      refreshBundled
        ? this.prices.refresh().catch(() => this.prices.readCached())
        : this.prices.readCached(),
      refreshBundled
        ? this.market.refresh().catch(() => this.market.readCached())
        : this.market.readCached(),
      refreshBundled
        ? this.defiLlamaMarket?.refresh().catch(() => this.defiLlamaMarket?.readCached())
        : this.defiLlamaMarket?.readCached(),
      refreshUser
        ? this.userAssets?.refresh(assetId).catch(() => this.userAssets?.readCached())
        : this.userAssets?.readCached()
    ])
    if (
      priceResult.status === 'rejected' &&
      dexResult.status === 'rejected' &&
      (userResult.status === 'rejected' || !userResult.value)
    ) {
      throw priceResult.reason
    }
    const prices: AssetPriceReadModel =
      priceResult.status === 'fulfilled'
        ? priceResult.value
        : {
            source: ASSET_PRICE_SOURCE,
            status: 'error',
            fetchedAt: 0,
            quotes: [],
            missingAssetIds: []
          }
    const dex = dexResult.status === 'fulfilled' ? dexResult.value : undefined
    const change = changeResult.status === 'fulfilled' ? changeResult.value : undefined
    const userAssets = userResult.status === 'fulfilled' ? userResult.value : undefined
    const bundledPrices = dex ? mergeAssetMarketChanges(prices, dex) : prices
    const bundled = change ? mergeDefiLlamaMarketChanges(bundledPrices, change) : bundledPrices
    return userAssets ? mergeAssetPriceModels(bundled, userAssets) : bundled
  }
}
