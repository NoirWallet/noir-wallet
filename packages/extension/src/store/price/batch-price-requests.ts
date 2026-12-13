import { MAXIMUM_ASSET_PRICE_ITEMS, type AssetPriceQuote } from '@/core/prices/asset-price'

export const FAST_PRICE_INTERVAL_MS = 5_000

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
