import { isRecord } from '@/lib/record'
import { RHEA_API_URL } from '@/config/intents'
import { resolveRheaPriceIdentity } from '@/core/prices/batch-price-identity'
import {
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import { request } from '@/lib/fetch'

const BATCH_PRICE_URL = `${RHEA_API_URL}/api/prices/batch`
const MAXIMUM_BATCH_SIZE = 50
function parseSourceUpdatedAt(value: unknown): number | null {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
  ) {
    return null
  }
  const timestamp = Date.parse(value)
  return Number.isSafeInteger(timestamp) &&
    timestamp > 0 &&
    new Date(timestamp).toISOString().slice(0, 19) === value.slice(0, 19)
    ? timestamp
    : null
}

async function readBatch(
  assetIds: readonly string[],
  walletIdsByQueryId: ReadonlyMap<string, ReadonlySet<string>>
): Promise<readonly AssetPriceQuote[]> {
  const payload = await request(BATCH_PRICE_URL, {
    json: { assetIds },
    errorDetails: false,
    timeoutMs: 4_000,
    maxBytes: 64 * 1024
  })
  const fetchedAt = Date.now()
  if (!isRecord(payload) || 'code' in payload || !Array.isArray(payload.prices)) return []

  const wanted = new Set(assetIds)
  const seen = new Set<string>()
  const prices = new Map<string, readonly AssetPriceQuote[]>()
  for (const row of payload.prices) {
    if (!isRecord(row) || typeof row.assetId !== 'string' || !wanted.has(row.assetId)) continue
    if (seen.has(row.assetId)) {
      prices.delete(row.assetId)
      continue
    }
    seen.add(row.assetId)
    if (row.status !== 'fresh') continue
    const priceUsd = typeof row.priceUsd === 'string' ? normalizeUsdPrice(row.priceUsd) : null
    const sourceUpdatedAt = parseSourceUpdatedAt(row.updatedAt)
    const walletIds = walletIdsByQueryId.get(row.assetId)
    if (!priceUsd || sourceUpdatedAt === null || !walletIds) continue
    prices.set(
      row.assetId,
      Array.from(walletIds, assetId =>
        Object.freeze({
          assetId,
          source: ASSET_PRICE_QUOTE_SOURCES.rheaBatch,
          priceUsd,
          sourceUpdatedAt,
          fetchedAt,
          freshness: 'fresh'
        } satisfies AssetPriceQuote)
      )
    )
  }
  return [...prices.values()].flat()
}

export async function readRheaBatchPrices(
  assetIds: readonly string[]
): Promise<readonly AssetPriceQuote[]> {
  const walletIdsByQueryId = new Map<string, Set<string>>()
  for (const inputId of assetIds) {
    const identity = resolveRheaPriceIdentity(inputId)
    if (!identity) continue
    const walletIds = walletIdsByQueryId.get(identity.queryId)
    if (walletIds) walletIds.add(identity.assetId)
    else walletIdsByQueryId.set(identity.queryId, new Set([identity.assetId]))
  }

  const queryIds = [...walletIdsByQueryId.keys()]
  const requests: Promise<readonly AssetPriceQuote[]>[] = []
  for (let offset = 0; offset < queryIds.length; offset += MAXIMUM_BATCH_SIZE) {
    const batch = queryIds.slice(offset, offset + MAXIMUM_BATCH_SIZE)
    requests.push(readBatch(batch, walletIdsByQueryId).catch(() => []))
  }
  return Object.freeze((await Promise.all(requests)).flat())
}
