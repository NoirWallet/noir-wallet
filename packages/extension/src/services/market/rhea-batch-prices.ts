import { EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID, MARKET_ASSETS } from '@/config/asset-market-assets'
import { WNEAR_NEAR_ASSET, ZEC_ZCASH_ASSET } from '@/config/intents'
import { getEvmNetworkConfigs, getRetiredEvmNetworkIdentities } from '@/config/networks'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { parseAssetId } from '@/core/chains/registry/asset-id'
import { BITCOIN_CHAIN_IDS, ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import {
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import { fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'

const BATCH_PRICE_URL = 'https://api.rhea.finance/api/prices/batch'
const MAXIMUM_BATCH_SIZE = 50
const NEAR_MAINNET = 'near:mainnet'
const WBTC = 'eip155:1/erc20:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599'
const WETH = 'eip155:1/erc20:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
const WBNB = 'eip155:56/erc20:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'
const WNEAR = `${NEAR_MAINNET}/${WNEAR_NEAR_ASSET}`
const WRAPPED_ZEC = `${NEAR_MAINNET}/${ZEC_ZCASH_ASSET}`

const nativePriceIds = new Map<string, string>([
  [`${BITCOIN_CHAIN_IDS.mainnet}/slip44:0`, WBTC],
  [`${ZCASH_CHAIN_IDS.mainnet}/slip44:133`, WRAPPED_ZEC],
  [`${NEAR_MAINNET}/slip44:397`, WNEAR]
])
const mainnetEvmChains = new Set<string>()
const evmNativeIdentities = [
  ...getEvmNetworkConfigs('mainnet').map(({ chainId, nativeCurrency }) => ({
    chainId,
    slip44Reference: nativeCurrency.slip44Reference
  })),
  ...getRetiredEvmNetworkIdentities('mainnet')
]
for (const { chainId, slip44Reference } of evmNativeIdentities) {
  mainnetEvmChains.add(chainId)
  const marketAsset = EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID[chainId]
  if (marketAsset === MARKET_ASSETS.eth || marketAsset === MARKET_ASSETS.bnb) {
    nativePriceIds.set(
      `${chainId}/slip44:${slip44Reference}`,
      marketAsset === MARKET_ASSETS.eth ? WETH : WBNB
    )
  }
}

const fastContractIds = new Set([
  WBTC,
  WETH,
  WBNB,
  WNEAR,
  WRAPPED_ZEC,
  `${NEAR_MAINNET}/nep141:nbtc.bridge.near`,
  `${NEAR_MAINNET}/nep141:eth.bridge.near`,
  'eip155:56/erc20:0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c',
  'eip155:137/erc20:0x7ceb23fd6bc0add59e62ac25578270cff1b9f619',
  'eip155:42161/erc20:0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
  'eip155:8453/erc20:0x4200000000000000000000000000000000000006'
])

interface PriceIdentity {
  readonly assetId: string
  readonly queryId: string
}

function resolvePriceIdentity(assetId: string): PriceIdentity | null {
  const nativeQueryId = nativePriceIds.get(assetId)
  if (nativeQueryId) return { assetId, queryId: nativeQueryId }
  try {
    const { chainId, namespace, reference, id } = parseAssetId(assetId)
    if (
      namespace === 'erc20' &&
      mainnetEvmChains.has(chainId) &&
      /^0x[0-9a-f]{40}$/i.test(reference)
    ) {
      const canonicalId = `${chainId}/${namespace}:${reference.toLowerCase()}`
      return { assetId: canonicalId, queryId: canonicalId }
    }
    if (chainId === NEAR_MAINNET && namespace === 'nep141') {
      parseNearAccountId(reference.replace(/%5F/g, '_'))
      return { assetId: id, queryId: id }
    }
  } catch {
    return null
  }
  return null
}

export function isFastPriceAsset(assetId: string): boolean {
  const identity = resolvePriceIdentity(assetId)
  return identity !== null && fastContractIds.has(identity.queryId)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
  const response = await fetchWithTimeout(BATCH_PRICE_URL, {
    ...jsonRequestInit({ method: 'POST' }, { assetIds }),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    acceptHttpErrors: 'status-only',
    timeoutMs: 4_000,
    maxBytes: 64 * 1024
  })
  if (!response.ok) return []
  const payload: unknown = await response.json()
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
    if (row.status !== 'fresh' || (row.source !== 'cex' && row.source !== 'rhea')) continue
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
    const identity = resolvePriceIdentity(inputId)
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
