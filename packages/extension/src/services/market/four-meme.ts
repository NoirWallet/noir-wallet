import {
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import Big from '@/lib/big'
import { request } from '@/lib/fetch'
import type { LaunchpadToken } from '@/services/tokens/pancakeswap'

const TOKEN_URL = 'https://four.meme/meme-api/v1/private/token/get/v2'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

interface CurveQuote {
  assetId: string
  curvePrice: string
}

async function readPrice(
  { assetId, address }: LaunchpadToken,
  signal: AbortSignal
): Promise<AssetPriceQuote | CurveQuote | null> {
  const payload = await request(`${TOKEN_URL}?address=${address}`, {
    signal,
    maxBytes: 64 * 1024,
    errorDetails: false
  })
  if (!isRecord(payload) || (payload.code !== 0 && payload.code !== '0')) return null
  const data = payload.data
  if (
    !isRecord(data) ||
    data.networkCode !== 'BSC' ||
    typeof data.address !== 'string' ||
    data.address.toLowerCase() !== address ||
    !isRecord(data.tokenPrice)
  )
    return null

  const { price, modifyDate } = data.tokenPrice
  if (typeof price !== 'string' || !/^\d{1,64}(?:\.\d{1,64})?$/.test(price)) return null
  const amount = normalizeUsdPrice(new Big(price).round(18, Big.roundDown).toFixed())
  const sourceUpdatedAt = Number(modifyDate)
  const fetchedAt = Date.now()
  if (
    !amount ||
    !Number.isSafeInteger(sourceUpdatedAt) ||
    Math.abs(fetchedAt - sourceUpdatedAt) > ASSET_PRICE_FRESH_MS
  )
    return null
  const pair = isRecord(data.dexPair) ? data.dexPair.pairAddress : null
  const inUsd =
    data.status === 'TRADE' || (typeof pair === 'string' && /^0x[0-9a-f]{40}$/i.test(pair))
  if (!inUsd) return { assetId, curvePrice: amount }
  return Object.freeze({
    assetId,
    source: ASSET_PRICE_QUOTE_SOURCES.fourMeme,
    priceUsd: amount,
    sourceUpdatedAt,
    fetchedAt,
    freshness: 'fresh'
  })
}

export async function readFourMemePrices(tokens: readonly LaunchpadToken[]) {
  const quotes: AssetPriceQuote[] = []
  const curvePrices = new Map<string, string>()
  if (!tokens.length) return { quotes, curvePrices }
  const signal = AbortSignal.timeout(2_000)
  const pending = tokens.values()
  async function load() {
    for (const token of pending) {
      if (signal.aborted) break
      const quote = await readPrice(token, signal).catch(() => null)
      if (!quote) continue
      if ('curvePrice' in quote) curvePrices.set(quote.assetId, quote.curvePrice)
      else quotes.push(quote)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, tokens.length) }, load))
  return { quotes, curvePrices }
}
