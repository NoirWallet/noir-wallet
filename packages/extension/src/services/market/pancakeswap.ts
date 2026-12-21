import {
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import Big from '@/lib/big'
import { request } from '@/lib/fetch'

const PRICE_URL = 'https://wallet-api.pancakeswap.com/v1/prices/list/'
const PRICE_BATCH_SIZE = 30

async function readPriceBatch(entries: readonly [string, string][]): Promise<AssetPriceQuote[]> {
  const keys = entries.map(([key]) => key).join(',')
  const payload = await request(PRICE_URL + encodeURIComponent(keys), {
    timeoutMs: 3000,
    maxBytes: 64 * 1024,
    errorDetails: false
  })
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  const fetchedAt = Date.now()
  const quotes: AssetPriceQuote[] = []
  for (const [key, assetId] of entries) {
    const value = (payload as Record<string, unknown>)[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    const priceUsd = normalizeUsdPrice(new Big(value).round(18, Big.roundDown).toFixed())
    if (!priceUsd) continue
    quotes.push(
      Object.freeze({
        assetId,
        source: ASSET_PRICE_QUOTE_SOURCES.pancakeSwap,
        priceUsd,
        sourceUpdatedAt: fetchedAt,
        fetchedAt,
        freshness: 'fresh'
      })
    )
  }
  return quotes
}

export async function readPancakeSwapPrices(assets: ReadonlyMap<string, string>) {
  const entries = [...assets]
  const batches = []
  for (let offset = 0; offset < entries.length; offset += PRICE_BATCH_SIZE) {
    const batch = entries.slice(offset, offset + PRICE_BATCH_SIZE)
    batches.push(readPriceBatch(batch).catch(() => []))
  }
  return (await Promise.all(batches)).flat()
}
