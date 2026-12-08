import { readNullableTokenString, readTokenString } from '@/lib/validate/string'
import { MAX_TOKEN_CLOCK_SKEW_MS, MAX_TOKEN_COUNT } from './constants'
import type { NearIntentsToken } from './types'

export function isSwapTokenRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function isCoinGeckoImageUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'coin-images.coingecko.com' &&
      url.username === '' &&
      url.password === '' &&
      url.pathname.startsWith('/coins/images/')
    )
  } catch {
    return false
  }
}

function parseSwapToken(value: unknown, now: number): NearIntentsToken {
  if (!isSwapTokenRecord(value)) throw new Error('Invalid Swap token')
  const assetId = readTokenString(value.assetId, 'asset ID', 512)
  const blockchain = readTokenString(value.blockchain, 'blockchain', 64)
  const symbol = readTokenString(value.symbol, 'symbol', 64)
  const decimals = value.decimals
  if (!Number.isSafeInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 255) {
    throw new Error('Invalid Swap token decimals')
  }
  if (typeof value.price !== 'number' || !Number.isFinite(value.price) || value.price < 0) {
    throw new Error('Invalid Swap token price')
  }
  const priceUpdatedAt = readTokenString(value.priceUpdatedAt, 'price timestamp', 64)
  const parsedTimestamp = Date.parse(priceUpdatedAt)
  if (
    !Number.isSafeInteger(parsedTimestamp) ||
    parsedTimestamp < 0 ||
    parsedTimestamp > now + MAX_TOKEN_CLOCK_SKEW_MS
  ) {
    throw new Error('Invalid Swap token price timestamp')
  }
  const contractAddress = readNullableTokenString(value.contractAddress, 'contract address', 256)
  const coingeckoId = readNullableTokenString(value.coingeckoId, 'CoinGecko ID', 128)
  const coingeckoIcon = readNullableTokenString(value.coingeckoIcon, 'CoinGecko icon URL', 2_048)
  if (
    coingeckoIcon !== undefined &&
    coingeckoIcon !== null &&
    !isCoinGeckoImageUrl(coingeckoIcon)
  ) {
    throw new Error('Invalid Swap token CoinGecko icon URL')
  }
  const icon = readNullableTokenString(value.icon === '' ? null : value.icon, 'icon URL', 2_048)
  if (icon !== undefined && icon !== null && !icon.startsWith('https://')) {
    throw new Error('Invalid Swap token icon URL')
  }
  return Object.freeze({
    assetId,
    blockchain,
    decimals: decimals as number,
    price: value.price,
    priceUpdatedAt,
    symbol,
    ...(contractAddress === undefined ? {} : { contractAddress }),
    ...(coingeckoId === undefined ? {} : { coingeckoId }),
    ...(coingeckoIcon === undefined ? {} : { coingeckoIcon }),
    ...(icon === undefined ? {} : { icon })
  })
}

export function parseSwapTokenCatalogResponse(
  value: unknown,
  now = Date.now()
): NearIntentsToken[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TOKEN_COUNT) {
    throw new Error('Invalid Swap token catalog')
  }
  const tokens = value.map(token => parseSwapToken(token, now))
  if (new Set(tokens.map(token => token.assetId)).size !== tokens.length) {
    throw new Error('Duplicate Swap token asset ID')
  }
  return tokens
}
