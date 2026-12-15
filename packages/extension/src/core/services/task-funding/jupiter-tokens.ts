import { fetchWithTimeout } from '@/lib/fetch-utils'

// Names and USD prices for the tokens task addresses hold. Only public mint addresses are sent.

export const JUPITER_TOKENS_API_URL = 'https://lite-api.jup.ag/tokens/v2'
const MAX_MINTS_PER_REQUEST = 100
const CACHE_MS = 60_000

export interface TaskTokenInfo {
  readonly symbol: string | null
  readonly usdPrice: string | null
}

export type TaskTokenInfoReader = (
  mints: readonly string[]
) => Promise<ReadonlyMap<string, TaskTokenInfo>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readSymbol(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const symbol = value.trim()
  return symbol.length > 0 && symbol.length <= 16 && !/[\u0000-\u001f<>]/.test(symbol)
    ? symbol
    : null
}

function readPrice(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value) : null
}

export function createJupiterTokenInfoReader(
  options: Readonly<{ baseUrl?: string; fetchImpl?: typeof fetch; now?: () => number }> = {}
): TaskTokenInfoReader {
  const baseUrl = options.baseUrl ?? JUPITER_TOKENS_API_URL
  const fetchImpl =
    options.fetchImpl ??
    ((input, init) => fetchWithTimeout(input, { ...init, acceptHttpErrors: true }))
  const now = options.now ?? Date.now
  const cache = new Map<string, { info: TaskTokenInfo; at: number }>()

  return async mints => {
    const at = now()
    const missing = [...new Set(mints)].filter(mint => {
      const hit = cache.get(mint)
      return !hit || at - hit.at >= CACHE_MS
    })
    for (let start = 0; start < missing.length; start += MAX_MINTS_PER_REQUEST) {
      const batch = missing.slice(start, start + MAX_MINTS_PER_REQUEST)
      const response = await fetchImpl(
        `${baseUrl}/search?${new URLSearchParams({ query: batch.join(',') })}`
      )
      const body: unknown = response.ok ? await response.json().catch(() => null) : null
      if (!Array.isArray(body)) throw new Error('Token prices are unavailable')
      for (const mint of batch) cache.set(mint, { info: { symbol: null, usdPrice: null }, at })
      for (const item of body) {
        if (!isRecord(item) || typeof item.id !== 'string' || !batch.includes(item.id)) continue
        cache.set(item.id, {
          info: Object.freeze({
            symbol: readSymbol(item.symbol),
            usdPrice: readPrice(item.usdPrice)
          }),
          at
        })
      }
    }
    return new Map(
      mints.map(mint => [mint, cache.get(mint)?.info ?? { symbol: null, usdPrice: null }])
    )
  }
}
