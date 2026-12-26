import { RHEA_CATALOG_BASE_URL } from '@/config/intents'
import {
  MAX_TOKEN_COUNT,
  isSwapTokenRecord,
  readTokenString,
  isCoinGeckoImageUrl
} from '@/services/swap/intents/intents-api'
import { PUBLIC_ASSET_OPTIONS, request } from '@/lib/fetch'

const ICON_REQUEST = { ...PUBLIC_ASSET_OPTIONS, timeoutMs: 8_000 }

const COINGECKO_MARKETS_API = 'https://api.coingecko.com/api/v3/coins/markets'
export const MAX_COINGECKO_ICON_COUNT = 250

export function parseCoinGeckoIconCatalogResponse(value: unknown): ReadonlyMap<string, string> {
  if (!Array.isArray(value) || value.length > MAX_COINGECKO_ICON_COUNT) {
    throw new Error('Invalid CoinGecko token icon catalog')
  }
  const icons = new Map<string, string>()
  for (const entry of value) {
    if (!isSwapTokenRecord(entry)) throw new Error('Invalid CoinGecko token icon')
    const id = readTokenString(entry.id, 'CoinGecko token icon ID', 128)
    const image = readTokenString(entry.image, 'CoinGecko token icon URL', 2_048)
    if (!isCoinGeckoImageUrl(image) || icons.has(id)) {
      throw new Error('Invalid CoinGecko token icon')
    }
    icons.set(id, image)
  }
  return icons
}

function parseRheaIconCatalogResponse(value: unknown): ReadonlyMap<string, string> {
  if (!Array.isArray(value) || value.length > MAX_TOKEN_COUNT) {
    throw new Error('Invalid Swap token icon catalog')
  }
  const icons = new Map<string, string>()
  for (const entry of value) {
    if (!isSwapTokenRecord(entry)) throw new Error('Invalid Swap token icon')
    const assetId = readTokenString(entry.assetId, 'icon asset ID', 512)
    if (entry.icon === undefined || entry.icon === null || entry.icon === '') continue
    const icon = readTokenString(entry.icon, 'icon URL', 2_048)
    if (!icon.startsWith('https://') || icons.has(assetId)) {
      throw new Error('Invalid Swap token icon URL')
    }
    icons.set(assetId, icon)
  }
  return icons
}

export async function fetchRheaTokenIcons(chain: string): Promise<ReadonlyMap<string, string>> {
  const url = new URL(
    `${RHEA_CATALOG_BASE_URL}/get_multichain_lending_tokens_data/${encodeURIComponent(chain)}.json`
  )
  const data = await request(url, ICON_REQUEST)
  return parseRheaIconCatalogResponse(data)
}

export async function fetchCoinGeckoTokenIcons(
  ids: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const url = new URL(COINGECKO_MARKETS_API)
  url.searchParams.set('vs_currency', 'usd')
  url.searchParams.set('ids', ids.join(','))
  url.searchParams.set('per_page', String(MAX_COINGECKO_ICON_COUNT))
  url.searchParams.set('page', '1')
  url.searchParams.set('sparkline', 'false')
  const data = await request(url, ICON_REQUEST)
  return parseCoinGeckoIconCatalogResponse(data)
}
