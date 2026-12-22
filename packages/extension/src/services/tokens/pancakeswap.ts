import { getEvmNetworkConfigs } from '@/config/networks'
import { parseAssetId } from '@/core/chains/registry/asset-id'
import type { AssetDisplayMetadata } from '@/core/chains/domain'
import { parseAssetDisplayMetadata } from '@/core/chains/registry'
import { InFlightRequests } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'

const ICON_CACHE_TTL_MS = 60_000
const MAX_ICON_CACHE_ENTRIES = 512
const icons = new Map<string, { iconUrl: string | undefined; expiresAt: number }>()
const pendingIcons = new InFlightRequests<string | undefined>()

const NATIVE_ADDRESS = '0x0000000000000000000000000000000000000000'
const TOKEN_BATCH_SIZE = 30
const PANCAKESWAP_CHAINS = new Set(['eip155:1', 'eip155:56', 'eip155:8453', 'eip155:42161'])
const mainnetChains = new Map<string, string>(
  getEvmNetworkConfigs('mainnet')
    .filter(network => PANCAKESWAP_CHAINS.has(network.chainId))
    .map(network => [network.chainId, network.nativeCurrency.slip44Reference])
)

export function pancakeSwapKey(assetId: string): string | null {
  if (!assetId.startsWith('eip155:')) return null
  try {
    const { chainId, namespace, reference } = parseAssetId(assetId)
    const native = mainnetChains.get(chainId)
    if (!native) return null
    const chain = chainId.slice('eip155:'.length)
    if (namespace === 'slip44' && reference === native) return `${chain}:${NATIVE_ADDRESS}`
    if (
      namespace !== 'erc20' ||
      !/^0x[0-9a-fA-F]{40}$/.test(reference) ||
      reference === NATIVE_ADDRESS
    )
      return null
    return `${chain}:${reference.toLowerCase()}`
  } catch {
    return null
  }
}

async function readTokenBatch(
  entries: readonly [string, string][],
  signal?: AbortSignal
): Promise<Map<string, AssetDisplayMetadata>> {
  const tokens = new Map<string, AssetDisplayMetadata>()
  const requested = new Map(entries)
  const url = new URL('https://stock-terminal-ws.pancakeswap.com/api/common/tokens')
  url.searchParams.set('tokens', entries.map(([key]) => key).join(','))
  const response = await request(url, { signal, timeoutMs: 3000, maxBytes: 256 * 1024 })
  if (
    !response ||
    typeof response !== 'object' ||
    !('tokens' in response) ||
    !Array.isArray(response.tokens)
  )
    return tokens
  for (const item of response.tokens) {
    if (
      !item ||
      !Number.isSafeInteger(item.chainId) ||
      item.unsupported === true ||
      typeof item.address !== 'string'
    )
      continue
    const assetId = requested.get(`${item.chainId}:${item.address.toLowerCase()}`)
    if (!assetId || tokens.has(assetId)) continue
    try {
      const metadata = parseAssetDisplayMetadata({
        name: item.name,
        symbol: item.symbol,
        decimals: item.decimals,
        ...(typeof item.logoURI === 'string' &&
        item.logoURI.startsWith('https://tokens.pancakeswap.finance/')
          ? { iconUrl: item.logoURI }
          : {})
      })
      tokens.set(assetId, metadata)
    } catch {
      continue
    }
  }
  return tokens
}

export async function readPancakeSwapTokens(assetIds: readonly string[], signal?: AbortSignal) {
  const tokens = new Map<string, AssetDisplayMetadata>()
  if (DEFAULT_NETWORK !== 'mainnet' || signal?.aborted) return tokens
  const requested = new Map<string, string>()
  for (const assetId of assetIds) {
    if (!assetId.includes('/erc20:')) continue
    const key = pancakeSwapKey(assetId)
    if (key) requested.set(key, assetId)
  }
  if (!requested.size) return tokens
  const entries = [...requested.entries()]
  const batches: Promise<Map<string, AssetDisplayMetadata>>[] = []
  for (let offset = 0; offset < entries.length; offset += TOKEN_BATCH_SIZE) {
    const batch = entries.slice(offset, offset + TOKEN_BATCH_SIZE)
    batches.push(readTokenBatch(batch, signal).catch(() => new Map()))
  }
  for (const batchTokens of await Promise.all(batches)) {
    for (const [assetId, metadata] of batchTokens) {
      if (!tokens.has(assetId)) tokens.set(assetId, metadata)
    }
  }
  return tokens
}

export async function getPancakeSwapTokenIcon(assetId: string): Promise<string | undefined> {
  const cached = icons.get(assetId)
  if (cached && cached.expiresAt > Date.now()) return cached.iconUrl
  return (
    pendingIcons.get(assetId) ??
    pendingIcons.start([assetId], async () => {
      const tokens = await readPancakeSwapTokens([assetId])
      const iconUrl = tokens.get(assetId)?.iconUrl
      icons.delete(assetId)
      if (icons.size >= MAX_ICON_CACHE_ENTRIES) icons.delete(icons.keys().next().value!)
      icons.set(assetId, { iconUrl, expiresAt: Date.now() + ICON_CACHE_TTL_MS })
      return iconUrl
    })
  ).catch(() => undefined)
}
