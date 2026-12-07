/**
 * The figures the dashboard reads from public data sources: protocol TVL from DefiLlama, coin
 * prices and market caps from CoinGecko, and Zcash shielded pool balances from ZecStats (CC BY
 * 4.0). The privacy-data Worker refreshes them on a schedule; the snapshot script saves a copy that
 * the page shows until the Worker answers. A source that fails keeps its last figures and the time
 * they were read, so the page can tell how old each one is.
 */
import {
  ZCASH_POOLS,
  type CoinFigures,
  type CoinGeckoData,
  type DefiLlamaData,
  type Entry,
  type MarketDocument,
  type MarketNeeds,
  type PoolFigures,
  type ProtocolFigures,
  type ZcashPool,
  type ZecStatsData
} from './types'

export const DEFILLAMA_URL = 'https://api.llama.fi/protocols'
export const COINGECKO_URL = 'https://api.coingecko.com/api/v3/coins/markets'
export const ZECSTATS_URL = 'https://zecstats.org/api/zec/summary'
/** ZecStats gives ZEC's daily price change; its weekly one comes from CoinGecko */
export const ZCASH_COIN = 'zcash'
const TIMEOUT_MS = 20_000

/** The protocols, coins and pools the registry's valuations read */
export function needsOf(entries: readonly Entry[]): MarketNeeds {
  const defillama = new Set<string>()
  const coingecko = new Set<string>()
  let zecstats = false
  for (const { valuation } of entries) {
    if (valuation.method === 'defillama') defillama.add(valuation.slug)
    else if (valuation.method === 'coingecko-mcap') coingecko.add(valuation.id)
    else if (valuation.method === 'zecstats') zecstats = true
  }
  if (zecstats) coingecko.add(ZCASH_COIN)
  return { defillama: [...defillama].sort(), coingecko: [...coingecko].sort(), zecstats }
}

/** The needs file the site publishes (privacy-needs.json); null if it is not one */
export function parseNeeds(value: unknown): MarketNeeds | null {
  if (!isRecord(value)) return null
  const strings = (list: unknown): string[] | null =>
    Array.isArray(list) && list.every(item => typeof item === 'string') ? list : null
  const defillama = strings(value.defillama)
  const coingecko = strings(value.coingecko)
  if (!defillama || !coingecko || typeof value.zecstats !== 'boolean') return null
  return { defillama, coingecko, zecstats: value.zecstats }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A figure that has to be above zero to mean anything (CoinGecko reports 0 for unknown caps) */
function positive(value: unknown): number | null {
  const number = finite(value)
  return number !== null && number > 0 ? number : null
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/** DefiLlama's /protocols list, narrowed to the slugs the registry uses */
export function parseDefiLlama(
  value: unknown,
  slugs: readonly string[],
  fetchedAt: string
): DefiLlamaData | null {
  if (!Array.isArray(value)) return null
  const wanted = new Set(slugs)
  const protocols: Record<string, ProtocolFigures> = {}
  for (const item of value) {
    if (!isRecord(item) || typeof item.slug !== 'string' || !wanted.has(item.slug)) continue
    const tvl = finite(item.tvl)
    if (tvl === null || tvl < 0) continue
    protocols[item.slug] = {
      tvl,
      change1d: finite(item.change_1d),
      change7d: finite(item.change_7d)
    }
  }
  return { fetchedAt, url: DEFILLAMA_URL, protocols }
}

/** CoinGecko's /coins/markets answer */
export function parseCoinGecko(value: unknown, fetchedAt: string): CoinGeckoData | null {
  if (!Array.isArray(value)) return null
  const coins: Record<string, CoinFigures> = {}
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    const price = positive(item.current_price)
    if (price === null) continue
    coins[item.id] = {
      price,
      marketCap: positive(item.market_cap),
      change24h:
        finite(item.price_change_percentage_24h_in_currency) ??
        finite(item.price_change_percentage_24h),
      change7d: finite(item.price_change_percentage_7d_in_currency)
    }
  }
  return { fetchedAt, url: COINGECKO_URL, coins }
}

/** ZecStats' summary: the ZEC price, the chain height and every shielded pool's balance */
export function parseZecStats(value: unknown, fetchedAt: string): ZecStatsData | null {
  if (!isRecord(value)) return null
  const { price, network, pools } = value
  if (!isRecord(price) || !isRecord(network) || !isRecord(pools)) return null
  const priceUsd = positive(price.usd)
  const height = positive(network.height)
  if (priceUsd === null || height === null || !isTime(pools.updatedAt)) return null
  const deltas = isRecord(pools.deltas) ? pools.deltas : {}
  const figures: Partial<Record<ZcashPool, PoolFigures>> = {}
  for (const pool of ZCASH_POOLS) {
    const zec = finite(pools[pool])
    if (zec === null || zec < 0) return null
    const delta = deltas[pool]
    figures[pool] = {
      zec,
      change1d: isRecord(delta) ? finite(delta.d1) : null,
      change7d: isRecord(delta) ? finite(delta.d7) : null
    }
  }
  return {
    fetchedAt,
    url: ZECSTATS_URL,
    updatedAt: pools.updatedAt,
    height,
    priceUsd,
    priceChange24h: finite(price.change24hPct),
    pools: figures as Record<ZcashPool, PoolFigures>
  }
}

function readStamp(value: Record<string, unknown>): { fetchedAt: string; url: string } | null {
  return isTime(value.fetchedAt) && typeof value.url === 'string'
    ? { fetchedAt: value.fetchedAt, url: value.url }
    : null
}

function readFigures<T>(
  value: unknown,
  read: (item: Record<string, unknown>) => T | null
): Record<string, T> | null {
  if (!isRecord(value)) return null
  const figures: Record<string, T> = {}
  for (const [key, item] of Object.entries(value)) {
    const figure = isRecord(item) ? read(item) : null
    if (figure !== null) figures[key] = figure
  }
  return figures
}

function readDefiLlama(value: unknown): DefiLlamaData | null {
  if (!isRecord(value)) return null
  const stamp = readStamp(value)
  const protocols = readFigures(value.protocols, item => {
    const tvl = finite(item.tvl)
    return tvl === null || tvl < 0
      ? null
      : { tvl, change1d: finite(item.change1d), change7d: finite(item.change7d) }
  })
  return stamp && protocols ? { ...stamp, protocols } : null
}

function readCoinGecko(value: unknown): CoinGeckoData | null {
  if (!isRecord(value)) return null
  const stamp = readStamp(value)
  const coins = readFigures(value.coins, item => {
    const price = positive(item.price)
    return price === null
      ? null
      : {
          price,
          marketCap: positive(item.marketCap),
          change24h: finite(item.change24h),
          change7d: finite(item.change7d)
        }
  })
  return stamp && coins ? { ...stamp, coins } : null
}

function readZecStats(value: unknown): ZecStatsData | null {
  if (!isRecord(value)) return null
  const stamp = readStamp(value)
  const priceUsd = positive(value.priceUsd)
  const height = positive(value.height)
  const pools = readFigures(value.pools, item => {
    const zec = finite(item.zec)
    return zec === null || zec < 0
      ? null
      : { zec, change1d: finite(item.change1d), change7d: finite(item.change7d) }
  })
  if (!stamp || priceUsd === null || height === null || !isTime(value.updatedAt) || !pools) {
    return null
  }
  if (!ZCASH_POOLS.every(pool => pool in pools)) return null
  return {
    ...stamp,
    updatedAt: value.updatedAt,
    height,
    priceUsd,
    priceChange24h: finite(value.priceChange24h),
    pools: pools as Record<ZcashPool, PoolFigures>
  }
}

/** A market document as the Worker serves it or the snapshot stores it; null if it is not one */
export function parseMarket(value: unknown): MarketDocument | null {
  if (!isRecord(value) || value.version !== 1 || !isTime(value.generatedAt)) return null
  return {
    version: 1,
    generatedAt: value.generatedAt,
    defillama: readDefiLlama(value.defillama),
    coingecko: readCoinGecko(value.coingecko),
    zecstats: readZecStats(value.zecstats)
  }
}

export interface FetchMarketOptions {
  readonly fetch?: typeof fetch
  readonly now?: () => Date
  /** The last document: a source that fails, or is not refreshed this time, keeps its figures */
  readonly previous?: MarketDocument | null
  /** 'prices' refreshes CoinGecko only, for the frequent price updates; 'all' reads every source */
  readonly scope?: 'prices' | 'all'
  /** A CoinGecko demo key, for higher rate limits */
  readonly coingeckoKey?: string
}

export function coingeckoUrl(ids: readonly string[]): string {
  const query = new URLSearchParams({
    vs_currency: 'usd',
    ids: ids.join(','),
    price_change_percentage: '24h,7d',
    per_page: '250'
  })
  return `${COINGECKO_URL}?${query}`
}

/** Reads the sources the needs call for and assembles a market document */
export async function fetchMarket(
  needs: MarketNeeds,
  options: FetchMarketOptions = {}
): Promise<MarketDocument> {
  const request = options.fetch ?? fetch
  const now = options.now ?? (() => new Date())
  const previous = options.previous ?? null
  const all = (options.scope ?? 'all') === 'all'
  const readJson = async (url: string, headers: Record<string, string> = {}): Promise<unknown> => {
    const response = await request(url, {
      // CoinGecko refuses requests without a User-Agent, and Workers send none by default
      headers: { Accept: 'application/json', 'User-Agent': 'privacy-dashboard/1.0', ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    return response.json()
  }
  const failed = () => null
  const [defillama, coingecko, zecstats] = await Promise.all([
    all && needs.defillama.length > 0
      ? readJson(DEFILLAMA_URL).then(
          value => parseDefiLlama(value, needs.defillama, now().toISOString()),
          failed
        )
      : null,
    needs.coingecko.length > 0
      ? readJson(
          coingeckoUrl(needs.coingecko),
          options.coingeckoKey ? { 'x-cg-demo-api-key': options.coingeckoKey } : {}
        ).then(value => parseCoinGecko(value, now().toISOString()), failed)
      : null,
    all && needs.zecstats
      ? readJson(ZECSTATS_URL).then(value => parseZecStats(value, now().toISOString()), failed)
      : null
  ])
  return {
    version: 1,
    generatedAt: now().toISOString(),
    defillama: defillama ?? previous?.defillama ?? null,
    coingecko: coingecko ?? previous?.coingecko ?? null,
    zecstats: zecstats ?? previous?.zecstats ?? null
  }
}
