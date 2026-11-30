import { parseAssetId } from '@/core/chains/registry'
import {
  ASSET_PRICE_EXPIRES_MS,
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import { fetchJsonWithTimeout } from '@/lib/fetch-utils'
import { DEFI_LLAMA_CURRENT_PRICE_URL } from './defi-llama-market-change-service'

const EVM_PRICE_CHAINS = new Map([
  ['eip155:1', 'ethereum'],
  ['eip155:10', 'optimism'],
  ['eip155:56', 'bsc'],
  ['eip155:100', 'xdai'],
  ['eip155:137', 'polygon'],
  ['eip155:143', 'monad'],
  ['eip155:196', 'xlayer'],
  ['eip155:8453', 'base'],
  ['eip155:9745', 'plasma'],
  ['eip155:42161', 'arbitrum'],
  ['eip155:43114', 'avax'],
  ['eip155:80094', 'berachain']
])

function defiLlamaContractId(assetId: string): string | null {
  const { chainId, namespace, reference } = parseAssetId(assetId)
  const evmChain = EVM_PRICE_CHAINS.get(chainId)
  if (evmChain && namespace === 'erc20' && /^0x[0-9a-f]{40}$/.test(reference)) {
    return `${evmChain}:${reference}`
  }
  if (
    chainId === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' &&
    namespace === 'token' &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(reference)
  ) {
    return `solana:${reference}`
  }
  if (chainId === 'near:mainnet' && namespace === 'nep141') {
    const account = decodeURIComponent(reference)
    if (
      /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(account) &&
      account.length >= 2 &&
      account.length <= 64
    ) {
      return `near:${account}`
    }
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function readDefiLlamaSwapPrice(
  assetId: string,
  decimals: number,
  now: () => number,
  fetcher?: typeof fetch
): Promise<AssetPriceQuote | null> {
  const coinId = defiLlamaContractId(assetId)
  if (!coinId) return null
  const payload = await fetchJsonWithTimeout(`${DEFI_LLAMA_CURRENT_PRICE_URL}/${coinId}`, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    maxBytes: 16 * 1024,
    timeoutMs: 4_000,
    ...(fetcher ? { fetcher } : {})
  })
  if (
    !isRecord(payload) ||
    !isRecord(payload.coins) ||
    !Object.prototype.hasOwnProperty.call(payload.coins, coinId)
  ) {
    return null
  }
  const row = payload.coins[coinId]
  if (
    !isRecord(row) ||
    row.decimals !== decimals ||
    typeof row.price !== 'number' ||
    typeof row.timestamp !== 'number' ||
    typeof row.confidence !== 'number' ||
    !Number.isFinite(row.confidence) ||
    row.confidence < 0.7 ||
    row.confidence > 1
  ) {
    return null
  }
  const priceUsd = normalizeUsdPrice(row.price)
  const sourceUpdatedAt = row.timestamp * 1_000
  const fetchedAt = now()
  const age = fetchedAt - sourceUpdatedAt
  if (
    !priceUsd ||
    !Number.isSafeInteger(sourceUpdatedAt) ||
    sourceUpdatedAt <= 0 ||
    age < -ASSET_PRICE_FRESH_MS ||
    age > ASSET_PRICE_EXPIRES_MS
  ) {
    return null
  }
  return Object.freeze({
    assetId,
    source: ASSET_PRICE_QUOTE_SOURCES.defiLlama,
    priceUsd,
    sourceUpdatedAt,
    fetchedAt,
    freshness: age <= ASSET_PRICE_FRESH_MS ? 'fresh' : 'stale'
  })
}
