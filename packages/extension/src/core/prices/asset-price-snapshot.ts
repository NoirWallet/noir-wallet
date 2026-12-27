import {
  ASSET_MARKET_CHANGE_EXPIRES_MS,
  ASSET_MARKET_CHANGE_FRESH_MS,
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  ASSET_PRICE_SOURCE,
  assetPriceAgeTimestamp,
  isBatchPrice,
  MAXIMUM_ASSET_PRICE_ITEMS,
  normalizePriceAssetId,
  normalizeUsdPrice,
  type AssetPriceQuote,
  type AssetPriceReadModel
} from './asset-price'

export interface CatalogPriceObservation {
  readonly assetId: string
  readonly priceUsd: string | number
  readonly updatedAt: string
}

export function agePrimaryQuote(quote: AssetPriceQuote, now: number): AssetPriceQuote | null {
  const isDex = quote.source === ASSET_PRICE_QUOTE_SOURCES.dexScreener
  const age = now - assetPriceAgeTimestamp(quote)
  if (age > (isDex ? ASSET_MARKET_CHANGE_EXPIRES_MS : ASSET_PRICE_EXPIRES_MS)) return null
  const freshness =
    age > (isDex ? ASSET_MARKET_CHANGE_FRESH_MS : ASSET_PRICE_FRESH_MS) ? 'stale' : quote.freshness
  const { marketChange, ...price } = quote
  const changeAge = marketChange ? now - marketChange.fetchedAt : 0
  return Object.freeze({
    ...price,
    freshness,
    ...(marketChange && changeAge <= ASSET_MARKET_CHANGE_EXPIRES_MS
      ? {
          marketChange: Object.freeze({
            ...marketChange,
            freshness:
              changeAge > ASSET_MARKET_CHANGE_FRESH_MS ? ('stale' as const) : marketChange.freshness
          })
        }
      : {})
  })
}

export function resolveAssetPriceSnapshot(
  primary: AssetPriceReadModel | null,
  observations: readonly CatalogPriceObservation[],
  now: number,
  swapPrices: readonly AssetPriceQuote[] = [],
  batchPrices: Iterable<AssetPriceQuote> = []
): AssetPriceReadModel {
  const quotes = new Map<string, AssetPriceQuote>()
  const missing = new Set(primary?.missingAssetIds)
  for (const quote of primary?.quotes ?? []) {
    const current = agePrimaryQuote(quote, now)
    if (current && quotes.size < MAXIMUM_ASSET_PRICE_ITEMS) {
      quotes.set(current.assetId, current)
      missing.delete(current.assetId)
    } else {
      missing.add(quote.assetId)
    }
  }
  for (const quote of [...swapPrices.filter(isBatchPrice), ...batchPrices]) {
    const candidate = agePrimaryQuote(quote, now)
    if (!candidate) continue
    const current = quotes.get(quote.assetId)
    if (
      current &&
      (isBatchPrice(current)
        ? current.fetchedAt >= candidate.fetchedAt
        : candidate.freshness === 'stale')
    )
      continue
    if (!current && quotes.size >= MAXIMUM_ASSET_PRICE_ITEMS) continue
    quotes.set(
      quote.assetId,
      current?.marketChange ? { ...candidate, marketChange: current.marketChange } : candidate
    )
    missing.delete(quote.assetId)
  }
  const candidates = new Map<string, AssetPriceQuote>()
  for (const observation of observations) {
    let assetId: string
    try {
      assetId = normalizePriceAssetId(observation.assetId)
    } catch {
      continue
    }
    if (quotes.get(assetId)?.freshness === 'fresh') continue
    const updatedAt = Date.parse(observation.updatedAt)
    const age = now - updatedAt
    if (!Number.isFinite(updatedAt) || updatedAt <= 0 || age < -ASSET_PRICE_FRESH_MS) continue
    const priceUsd = normalizeUsdPrice(observation.priceUsd)
    if (!priceUsd) continue
    if (age > ASSET_PRICE_EXPIRES_MS) {
      if (!quotes.has(assetId)) missing.add(assetId)
      continue
    }
    const current = candidates.get(assetId)
    if (current && current.sourceUpdatedAt > updatedAt) continue
    candidates.set(
      assetId,
      Object.freeze({
        assetId,
        source: ASSET_PRICE_QUOTE_SOURCES.confidentialCatalog,
        priceUsd,
        sourceUpdatedAt: updatedAt,
        fetchedAt: updatedAt,
        freshness: age <= ASSET_PRICE_FRESH_MS ? 'fresh' : 'stale'
      })
    )
  }
  const newestCandidates = [...candidates.values()].sort(
    (first, second) => second.sourceUpdatedAt - first.sourceUpdatedAt
  )
  for (const candidate of newestCandidates) {
    const { assetId } = candidate
    const current = quotes.get(assetId)
    if (candidate.freshness === 'stale' && current) continue
    if (!current && quotes.size >= MAXIMUM_ASSET_PRICE_ITEMS) {
      missing.add(assetId)
      continue
    }
    quotes.set(assetId, candidate)
    missing.delete(assetId)
  }
  for (const quote of swapPrices) {
    if (isBatchPrice(quote)) continue
    const candidate = agePrimaryQuote(quote, now)
    if (!candidate) continue
    const current = quotes.get(candidate.assetId)
    if (
      current
        ? current.freshness === 'fresh' || current.sourceUpdatedAt >= candidate.sourceUpdatedAt
        : quotes.size >= MAXIMUM_ASSET_PRICE_ITEMS
    ) {
      continue
    }
    quotes.set(candidate.assetId, candidate)
    missing.delete(candidate.assetId)
  }
  const resolved = Object.freeze([...quotes.values()])
  return Object.freeze({
    source: ASSET_PRICE_SOURCE,
    status:
      resolved.length === 0
        ? 'error'
        : missing.size > 0 || resolved.some(quote => quote.freshness === 'stale')
          ? 'partial'
          : 'ready',
    fetchedAt: resolved.reduce(
      (latest, quote) => Math.max(latest, quote.fetchedAt),
      primary?.fetchedAt ?? 0
    ),
    quotes: resolved,
    missingAssetIds: Object.freeze([...missing].slice(0, MAXIMUM_ASSET_PRICE_ITEMS))
  })
}
