import { getEvmNetworkConfigs } from '@/config/networks'
import { parseAssetId } from '@/core/chains/registry/asset-id'
import type { AssetDisplayMetadata } from '@/core/chains/domain'
import { parseAssetDisplayMetadata } from '@/core/chains/registry'
import { InFlightRequests } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'

export interface LaunchpadToken {
  readonly assetId: string
  readonly address: `0x${string}`
  readonly platform?: 'flap' | 'four-meme'
  readonly destinationPool?: string
}

interface TokenInfo {
  readonly metadata?: AssetDisplayMetadata
  readonly launchpad?: LaunchpadToken
}

const TOKEN_BATCH_SIZE = 10
const MAX_TOKEN_CACHE_ENTRIES = 512
const tokenCache = new Map<string, { info: TokenInfo; expiresAt: number }>()
const pendingTokens = new InFlightRequests<Map<string, TokenInfo>>()

const NATIVE_ADDRESS = '0x0000000000000000000000000000000000000000'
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

function parseLaunchpad(
  assetId: string,
  extensions: unknown,
  classification: unknown
): TokenInfo['launchpad'] {
  const extra = extensions && typeof extensions === 'object' ? extensions : {}
  const labels = Array.isArray(classification) ? classification : []
  const name =
    'launchpad' in extra
      ? extra.launchpad
      : labels.find(label => label === 'flap' || label === 'four-meme')
  const token = bscToken(assetId)
  if (!token) return
  if (name === 'four-meme') return { ...token, platform: name }
  if (name !== 'flap') return
  const pool = 'destinationPool' in extra ? extra.destinationPool : undefined
  if (pool != null && (typeof pool !== 'string' || !/^0x[\da-f]{40}$/i.test(pool))) return
  return { ...token, platform: name, destinationPool: pool?.toLowerCase() }
}

function bscToken(assetId: string): LaunchpadToken | undefined {
  const address = /^eip155:56\/erc20:(0x[\da-f]{40})$/i.exec(assetId)?.[1]
  if (address) return { assetId, address: address.toLowerCase() as `0x${string}` }
}

function* tokenBatches(assetIds: readonly string[]) {
  const ids = [...new Set(assetIds)]
  for (let offset = 0; offset < ids.length; offset += TOKEN_BATCH_SIZE) {
    yield ids.slice(offset, offset + TOKEN_BATCH_SIZE)
  }
}

async function fetchTokenBatch(assetIds: readonly string[], signal?: AbortSignal) {
  const tokens = new Map<string, TokenInfo>()
  if (DEFAULT_NETWORK !== 'mainnet' || signal?.aborted) return tokens
  const requested = new Map<string, string>()
  for (const assetId of assetIds) {
    if (!assetId.includes('/erc20:')) continue
    const key = pancakeSwapKey(assetId)
    if (key) requested.set(key, assetId)
  }
  if (!requested.size) return tokens
  const url = new URL('https://stock-terminal-ws.pancakeswap.com/api/common/tokens')
  url.searchParams.set('tokens', [...requested.keys()].join(','))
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
    const launchpad = parseLaunchpad(assetId, item.extensions, item.classification)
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
      tokens.set(assetId, { metadata, launchpad })
    } catch {
      if (launchpad) tokens.set(assetId, { launchpad })
    }
  }
  for (const id of requested.values()) {
    const info = tokens.get(id) ?? {}
    const expiresAt = Date.now() + (info.launchpad ? 60 * 60_000 : 60_000)
    tokenCache.delete(id)
    tokenCache.set(id, { info, expiresAt })
    if (tokenCache.size > MAX_TOKEN_CACHE_ENTRIES)
      tokenCache.delete(tokenCache.keys().next().value!)
  }
  return tokens
}

export async function readPancakeSwapTokens(assetIds: readonly string[], signal?: AbortSignal) {
  const tokens = new Map<string, AssetDisplayMetadata>()
  for (const batch of tokenBatches(assetIds)) {
    for (const [id, info] of await fetchTokenBatch(batch, signal)) {
      if (info.metadata) tokens.set(id, info.metadata)
    }
  }
  return tokens
}

async function lookupTokens(assetIds: readonly string[]) {
  const tokens = new Map<string, TokenInfo>()
  if (DEFAULT_NETWORK !== 'mainnet') return tokens
  const requests = new Set<Promise<Map<string, TokenInfo>>>()
  const missing: string[] = []
  for (const id of assetIds) {
    const cached = tokenCache.get(id)
    if (cached && cached.expiresAt > Date.now()) tokens.set(id, cached.info)
    else {
      const pending = pendingTokens.get(id)
      if (pending) requests.add(pending)
      else missing.push(id)
    }
  }
  for (const batch of tokenBatches(missing)) {
    requests.add(pendingTokens.start(batch, () => fetchTokenBatch(batch)))
  }
  for (const result of await Promise.allSettled(requests)) {
    if (result.status === 'fulfilled') {
      for (const [id, info] of result.value) tokens.set(id, info)
    }
  }
  return tokens
}

export async function resolveBscLaunchpads(assetIds: readonly string[]) {
  const ids = assetIds.filter(id => id.startsWith('eip155:56/erc20:'))
  const tokens = await lookupTokens(ids)
  const fourMeme: LaunchpadToken[] = []
  const flap: LaunchpadToken[] = []
  const unclassified: LaunchpadToken[] = []
  const other: string[] = []
  for (const id of assetIds) {
    const launchpad = tokens.get(id)?.launchpad
    if (launchpad?.platform === 'four-meme') fourMeme.push(launchpad)
    else if (launchpad) flap.push(launchpad)
    else {
      other.push(id)
      const token = bscToken(id)
      if (token) unclassified.push(token)
    }
  }
  return { fourMeme, flap, unclassified, other }
}

export async function getPancakeSwapTokenIcon(assetId: string): Promise<string | undefined> {
  return (await lookupTokens([assetId])).get(assetId)?.metadata?.iconUrl
}
