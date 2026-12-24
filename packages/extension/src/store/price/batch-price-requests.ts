import { MAXIMUM_ASSET_PRICE_ITEMS, type AssetPriceQuote } from '@/core/prices/asset-price'
import { readBscLaunchpadPrices } from '@/services/market/bsc-launchpad-prices'
import { readFourMemePrices } from '@/services/market/four-meme'
import { readPancakeSwapPrices } from '@/services/market/pancakeswap'
import { readRheaBatchPrices, supportsRheaBatchPrice } from '@/services/market/rhea-batch-prices'
import { pancakeSwapKey, resolveBscLaunchpads } from '@/services/tokens/pancakeswap'

export const FAST_PRICE_INTERVAL_MS = 5_000

export function supportsBatchPrice(assetId: string): boolean {
  return pancakeSwapKey(assetId) !== null || supportsRheaBatchPrice(assetId)
}

export async function readBatchPrices(
  assetIds: readonly string[]
): Promise<readonly AssetPriceQuote[]> {
  const pancake = new Map<string, string>()
  const other = []
  for (const assetId of assetIds) {
    const key = pancakeSwapKey(assetId)
    if (key) pancake.set(key, assetId.toLowerCase())
    else other.push(assetId)
  }
  const [prices, remaining] = await Promise.all([
    readPancakeSwapPrices(pancake),
    readRheaBatchPrices(other)
  ])
  const quotes = [...prices, ...remaining]
  const missing = new Set(pancake.values())
  for (const quote of prices) missing.delete(quote.assetId)
  if (!missing.size) return Object.freeze(quotes)
  function collect(results: readonly AssetPriceQuote[]) {
    for (const quote of results) {
      if (missing.delete(quote.assetId)) quotes.push(quote)
    }
  }
  const routes = await resolveBscLaunchpads([...missing])
  const [four, flap, fallback] = await Promise.all([
    readFourMemePrices(routes.fourMeme),
    readBscLaunchpadPrices(routes.flap, quotes).catch(() => []),
    readRheaBatchPrices(routes.other)
  ])
  collect([...four.quotes, ...flap, ...fallback])
  const unresolved = [...routes.fourMeme, ...routes.unclassified].filter(token =>
    missing.has(token.assetId)
  )
  if (unresolved.length)
    collect(await readBscLaunchpadPrices(unresolved, quotes, four.curvePrices).catch(() => []))
  for (const id of routes.other) missing.delete(id)
  if (missing.size) collect(await readRheaBatchPrices([...missing]))
  return Object.freeze(quotes)
}

export class BatchPriceRequests {
  private readonly pending = new Map<string, Promise<ReadonlyMap<string, AssetPriceQuote>>>()
  private readonly recent = new Map<string, { startedAt: number; quote?: AssetPriceQuote }>()

  constructor(
    private readonly fetchPrices: (ids: readonly string[]) => Promise<readonly AssetPriceQuote[]>,
    private readonly now: () => number
  ) {}

  async read(ids: readonly string[], force = false): Promise<readonly AssetPriceQuote[]> {
    const assetIds = [...new Set(ids)]
    const startedAt = this.now()
    const missing = assetIds.filter(id => {
      const cached = this.recent.get(id)
      return (
        !this.pending.has(id) &&
        (force || !cached || startedAt - cached.startedAt >= FAST_PRICE_INTERVAL_MS)
      )
    })
    if (missing.length) {
      const request = this.fetchPrices(missing)
        .catch(() => [])
        .then(quotes => {
          const byId = new Map(quotes.map(quote => [quote.assetId, quote]))
          for (const id of missing) {
            this.pending.delete(id)
            this.recent.delete(id)
            this.recent.set(id, { startedAt, quote: byId.get(id) })
          }
          while (this.recent.size > MAXIMUM_ASSET_PRICE_ITEMS) {
            const oldest = this.recent.keys().next().value
            if (oldest === undefined) break
            this.recent.delete(oldest)
          }
          return byId
        })
      for (const id of missing) this.pending.set(id, request)
    }
    const results = await Promise.all(
      assetIds.map(async id => {
        const flight = this.pending.get(id)
        return flight ? (await flight).get(id) : this.recent.get(id)?.quote
      })
    )
    return results.filter((quote): quote is AssetPriceQuote => quote !== undefined)
  }
}
