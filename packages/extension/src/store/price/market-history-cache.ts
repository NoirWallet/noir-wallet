import { isPlainRecord as isRecord } from '@/lib/record'
import { createMarketAssetId, type MarketAssetId } from '@/core/prices/market-asset'
import {
  isAssetMarketHistoryRange,
  normalizeMarketHistoryPrice,
  type AssetMarketHistoryPoint,
  type AssetMarketHistoryRange,
  type AssetMarketHistorySource
} from '@/core/prices/asset-market-history'

export const MARKET_HISTORY_CACHE_VERSION = 2
export const MAXIMUM_MARKET_HISTORY_CACHE_ENTRIES = 100

export interface MarketHistoryCacheEntry {
  readonly marketAssetId: MarketAssetId
  readonly range: AssetMarketHistoryRange
  readonly source: AssetMarketHistorySource
  readonly fetchedAt: number
  readonly points: readonly AssetMarketHistoryPoint[]
}

export interface MarketHistoryCacheSnapshot {
  readonly version: typeof MARKET_HISTORY_CACHE_VERSION
  readonly entries: readonly MarketHistoryCacheEntry[]
}

export interface MarketHistoryCacheRepository {
  readonly get: () => Promise<MarketHistoryCacheSnapshot | null>
  readonly put: (snapshot: MarketHistoryCacheSnapshot) => Promise<void>
}

function readTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid ${label}`)
  return value as number
}

function readCachedPoints(value: unknown): readonly AssetMarketHistoryPoint[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 100) {
    throw new Error('Invalid cached market history points')
  }
  const points = value.map(point => {
    if (!isRecord(point) || Object.keys(point).length !== 2) {
      throw new Error('Invalid cached market history point')
    }
    return Object.freeze({
      priceUsd: normalizeMarketHistoryPrice(point.priceUsd),
      timestamp: readTimestamp(point.timestamp, 'cached market history point timestamp')
    })
  })
  if (points.some((point, index) => index > 0 && point.timestamp <= points[index - 1].timestamp)) {
    throw new Error('Cached market history points must be ordered')
  }
  return Object.freeze(points)
}

export function parseMarketHistoryCacheSnapshot(value: unknown): MarketHistoryCacheSnapshot | null {
  if (value === null) return null
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    value.version !== MARKET_HISTORY_CACHE_VERSION ||
    !Array.isArray(value.entries) ||
    value.entries.length > MAXIMUM_MARKET_HISTORY_CACHE_ENTRIES
  ) {
    throw new Error('Invalid market history cache')
  }
  const entries = value.entries.map(entry => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).length !== 5 ||
      typeof entry.marketAssetId !== 'string' ||
      !isAssetMarketHistoryRange(entry.range) ||
      (entry.source !== 'geckoterminal-keyless' &&
        entry.source !== 'coinmarketcap-keyless' &&
        entry.source !== 'coingecko-keyless')
    ) {
      throw new Error('Invalid cached market history entry')
    }
    return Object.freeze({
      marketAssetId: createMarketAssetId(entry.marketAssetId),
      range: entry.range,
      source: entry.source,
      fetchedAt: readTimestamp(entry.fetchedAt, 'market history cache timestamp'),
      points: readCachedPoints(entry.points)
    })
  })
  const keys = entries.map(entry => `${entry.marketAssetId}:${entry.range}`)
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate market history cache entry')
  return Object.freeze({ version: MARKET_HISTORY_CACHE_VERSION, entries: Object.freeze(entries) })
}
