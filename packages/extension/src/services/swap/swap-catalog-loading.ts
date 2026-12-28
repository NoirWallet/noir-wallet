import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { getRheaSwapTokenRouteAddress, type RheaSwapToken } from '@/services/swap/rhea'
import {
  getBundledInitialProductAssetDefinitions,
  getInitialProductChainDefinitions,
  type ChainDefinition
} from '@/core/chains/registry'
import { retrySwapRead, rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { getChainFromAssetId } from '@/lib/format'
import { createDebugRequestId, logDebugTiming, traceDebugStage } from '@/lib/logger'
import { resolveEvmChainIconAlias } from '@/config/icons'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import {
  ASSET_PRICE_SOURCE_ASSETS,
  EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID,
  getEvmNativeProtocolAssetId
} from '@/config/asset-market-assets'
import { getEvmNetworkConfigs } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { Network } from '@/types'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapChainDescriptor
} from '@/core/swap/rhea-swap-request'

const testnetDisplayChains: readonly RheaSwapChainDescriptor[] = [
  ...RHEA_SWAP_CHAIN_CATALOG.filter(chain => chain.walletFamily !== 'evm'),
  ...getEvmNetworkConfigs('testnet').map(
    (network): RheaSwapChainDescriptor => ({
      apiChainId: `${network.numericChainId}`,
      tokenListChainId: network.numericChainId,
      blockchain: network.iconChain,
      displayName: network.displayName,
      walletFamily: 'evm'
    })
  )
]

export function getSwapChainCatalog(network = DEFAULT_NETWORK) {
  return network === 'testnet' ? testnetDisplayChains : RHEA_SWAP_CHAIN_CATALOG
}

const productChains = new Map<Network, ReturnType<typeof getInitialProductChainDefinitions>>()

export function getSwapWalletChainId(
  descriptor: RheaSwapChainDescriptor,
  network = DEFAULT_NETWORK
) {
  if (descriptor.walletFamily === 'evm') return getSwapEvmChainId(descriptor.apiChainId) ?? null
  if (!descriptor.walletFamily) return null
  let chains = productChains.get(network)
  if (!chains) {
    chains = getInitialProductChainDefinitions(network)
    productChains.set(network, chains)
  }
  const [first, second] = chains.filter(chain => chain.family === descriptor.walletFamily)
  return first && !second ? first.id : null
}

export function getSwapEvmChainId(apiChainId: string): string | undefined {
  return /^\d+$/.test(apiChainId) ? `eip155:${apiChainId}` : undefined
}

const nativeProtocolAssets = new Map(Object.entries(ASSET_PRICE_SOURCE_ASSETS))

export function getSwapCatalogDisplaySeeds(chainIds: readonly number[]): readonly RheaSwapToken[] {
  const supported = new Set(chainIds)
  const seed = (
    input: Pick<
      RheaSwapToken,
      | 'assetId'
      | 'blockchain'
      | 'contractAddress'
      | 'decimals'
      | 'symbol'
      | 'rheaChainId'
      | 'tokenListChainId'
      | 'rheaAddress'
      | 'isNative'
    >
  ): RheaSwapToken =>
    Object.freeze({
      ...input,
      icon: null,
      price: 0,
      priceUpdatedAt: new Date(0).toISOString(),
      sources: Object.freeze([]),
      isDisplaySeed: true
    })
  const builtIn = getEvmNetworkConfigs(DEFAULT_NETWORK).flatMap(network => {
    if (!supported.has(network.numericChainId)) return []
    const descriptor = getSwapChainCatalog().find(
      chain => getSwapWalletChainId(chain) === network.chainId
    )
    if (!descriptor) return []
    const nativeAssetId =
      network.networkMode === 'testnet'
        ? `${network.chainId}/slip44:${network.nativeCurrency.slip44Reference}`
        : getEvmNativeProtocolAssetId(network.chainId)
    const usdcAssetId = EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID[network.chainId]
    return [
      ...(nativeAssetId
        ? [
            seed({
              assetId: nativeAssetId,
              blockchain: descriptor.blockchain,
              contractAddress: null,
              decimals: network.nativeCurrency.decimals,
              symbol: network.nativeCurrency.symbol,
              rheaChainId: descriptor.apiChainId,
              tokenListChainId: descriptor.tokenListChainId,
              rheaAddress: nativeAssetId,
              isNative: true
            })
          ]
        : []),
      ...(usdcAssetId && network.usdcContract
        ? [
            seed({
              assetId: usdcAssetId,
              blockchain: descriptor.blockchain,
              contractAddress: network.usdcContract.toLowerCase(),
              decimals: 6,
              symbol: 'USDC',
              rheaChainId: descriptor.apiChainId,
              tokenListChainId: descriptor.tokenListChainId,
              rheaAddress: network.usdcContract.toLowerCase(),
              isNative: false
            })
          ]
        : [])
    ]
  })
  const otherDescriptors = RHEA_SWAP_CHAIN_CATALOG.filter(
    chain => chain.walletFamily !== 'evm' && supported.has(chain.tokenListChainId)
  )
  const otherNative = getBundledInitialProductAssetDefinitions('mainnet').flatMap(native => {
    if (native.kind !== 'native') return []
    const descriptor = otherDescriptors.find(
      chain => getSwapWalletChainId(chain, 'mainnet') === native.chainId
    )
    const assetId = descriptor && nativeProtocolAssets.get(descriptor.blockchain)
    if (!descriptor || !assetId) return []
    return [
      seed({
        assetId,
        blockchain: descriptor.blockchain,
        contractAddress: null,
        decimals: native.metadata.decimals,
        symbol: native.metadata.symbol,
        rheaChainId: descriptor.apiChainId,
        tokenListChainId: descriptor.tokenListChainId,
        rheaAddress: assetId,
        isNative: true
      })
    ]
  })
  return Object.freeze([...otherNative, ...builtIn])
}

export interface SwapInitialCatalogOptions {
  readonly catalogScope?: string | null
  readonly sourceAssetId?: string | null
  readonly destinationAssetId?: string | null
  readonly destinationApiChainId?: string | null
  readonly defaultSourceChainId?: string | null
  readonly savedSourceAssetId?: string | null
  readonly savedDestinationAssetId?: string | null
  readonly enabledChains?: readonly ChainDefinition[]
  readonly enabledChainsError?: boolean
}

export function getEnabledSwapChains(enabledChains: readonly ChainDefinition[] = []) {
  return DEFAULT_NETWORK === 'mainnet' ? getSwapDisplayChains(enabledChains) : []
}

export function isSwapNetworkEnabled(
  chain: ChainDefinition,
  enabledFlags: readonly ChainFeatureFlagValue[]
) {
  return (
    isNewWalletFamilyEnabled(chain.family, enabledFlags) && getSwapDisplayChains([chain]).length > 0
  )
}

export function getSwapDisplayChains(enabledChains: readonly ChainDefinition[] = []) {
  const seen = new Set<number>()
  return enabledChains.flatMap(chain => {
    if (chain.network.kind !== DEFAULT_NETWORK) return []
    const match = getSwapChainCatalog().find(
      candidate =>
        candidate.walletFamily === chain.family && getSwapWalletChainId(candidate) === chain.id
    )
    if (!match || seen.has(match.tokenListChainId)) return []
    seen.add(match.tokenListChainId)
    return [match]
  })
}

export function getUnavailableSwapNetworks(enabledChains: readonly ChainDefinition[] = []) {
  const supportedIds = new Set(
    getSwapDisplayChains(enabledChains).map(chain => getSwapWalletChainId(chain))
  )
  return enabledChains.flatMap(chain => {
    if (chain.family !== 'evm' || supportedIds.has(chain.id)) return []
    const descriptor = RHEA_SWAP_CHAIN_CATALOG.find(
      candidate => chain.id === getSwapEvmChainId(candidate.apiChainId)
    )
    return [
      {
        id: descriptor?.blockchain ?? chain.id,
        label: chain.displayName,
        iconChain: resolveEvmChainIconAlias(chain.id)
      }
    ]
  })
}

export function isSwapAssetOnEnabledChain(
  assetId: string | null | undefined,
  enabledChains: readonly ChainDefinition[] | undefined
): boolean {
  const chain = getSwapCatalogChainForAsset(assetId)
  return Boolean(
    chain &&
    enabledChains &&
    getSwapDisplayChains(enabledChains).some(enabled => enabled.apiChainId === chain.apiChainId)
  )
}

export function canReverseSwapPair(
  tokenIn: RheaSwapToken | null,
  tokenOut: RheaSwapToken | null,
  enabledChains: readonly ChainDefinition[] | undefined
): boolean {
  return Boolean(
    tokenIn &&
    tokenOut &&
    getSwapDisplayChains(enabledChains).some(chain => chain.apiChainId === tokenOut.rheaChainId)
  )
}

export function isSameSwapTokenRouteIdentity(
  left: RheaSwapToken | null,
  right: RheaSwapToken | null
): boolean {
  if (!left || !right) return left === right
  return (
    left.assetId === right.assetId &&
    left.rheaChainId === right.rheaChainId &&
    getRheaSwapTokenRouteAddress(left) === getRheaSwapTokenRouteAddress(right) &&
    left.decimals === right.decimals &&
    left.isNative === right.isNative
  )
}

function resolveReverseCatalogToken(
  catalog: readonly RheaSwapToken[],
  token: RheaSwapToken
): RheaSwapToken | undefined {
  const sameAddress = (candidate: RheaSwapToken) =>
    candidate.rheaChainId === token.rheaChainId &&
    getRheaSwapTokenRouteAddress(candidate) === getRheaSwapTokenRouteAddress(token)
  const matchesRoute = (candidate: RheaSwapToken) =>
    sameAddress(candidate) &&
    candidate.decimals === token.decimals &&
    candidate.isNative === token.isNative
  const match = findSwapTokenInCatalog(catalog, token) ?? catalog.find(matchesRoute)
  if (match) return match
  return catalog.some(candidate => candidate.assetId === token.assetId || sameAddress(candidate))
    ? undefined
    : token
}

export async function loadReversedSwapPair(input: {
  readonly tokenIn: RheaSwapToken
  readonly tokenOut: RheaSwapToken
  readonly isCancelled: () => boolean
  readonly loadSources: () => Promise<readonly RheaSwapToken[]>
  readonly loadDestinations: () => Promise<readonly RheaSwapToken[]>
}): Promise<{ tokenIn: RheaSwapToken; tokenOut: RheaSwapToken } | null> {
  const [sources, crossChainDestinations] = await Promise.all([
    input.loadSources(),
    input.tokenIn.rheaChainId === input.tokenOut.rheaChainId
      ? Promise.resolve([])
      : input.loadDestinations()
  ])
  const destinations =
    input.tokenIn.rheaChainId === input.tokenOut.rheaChainId ? sources : crossChainDestinations
  if (input.isCancelled()) return null
  const tokenIn = resolveReverseCatalogToken(sources, input.tokenOut)
  const tokenOut = resolveReverseCatalogToken(destinations, input.tokenIn)
  if (!tokenIn || !tokenOut)
    throw new Error('This pair is unavailable in the reverse direction. Try another asset.')
  return { tokenIn, tokenOut }
}

export function getSwapCatalogChainForAsset(assetId?: string | null) {
  if (!assetId) return undefined
  if (
    assetId === ASSET_PRICE_SOURCE_ASSETS.bnb ||
    /^nep141:bnb-0x[0-9a-f]{40}\.omdep\.near$/i.test(assetId)
  ) {
    return RHEA_SWAP_CHAIN_CATALOG.find(chain => chain.apiChainId === '56')
  }
  const numericChain =
    /^nep245:[^:]+:([0-9]+)_/.exec(assetId)?.[1] ?? /^eip155:([0-9]+)(?:\/|$)/.exec(assetId)?.[1]
  if (numericChain) return getSwapChainCatalog().find(chain => chain.apiChainId === numericChain)
  const chainId = assetId.split('/')[0]
  const registered = getSwapChainCatalog().find(chain => getSwapWalletChainId(chain) === chainId)
  if (registered || assetId.startsWith('bip122:')) {
    return registered
  }
  const blockchain = getChainFromAssetId(assetId)
  const aliases: Readonly<Record<string, string>> = {
    ethereum: 'eth',
    polygon: 'pol',
    optimism: 'op',
    avalanche: 'avax',
    arbitrum: 'arb',
    berachain: 'bera'
  }
  return RHEA_SWAP_CHAIN_CATALOG.find(
    chain =>
      chain.blockchain === (aliases[blockchain] ?? blockchain) ||
      (chain.walletFamily !== 'evm' && chain.walletFamily === blockchain)
  )
}

export function getNativeZecSwapToken(...catalogs: readonly (readonly RheaSwapToken[])[]) {
  const chain = getSwapCatalogChainForAsset(ASSET_PRICE_SOURCE_ASSETS.zec)
  const seed = chain && getSwapCatalogDisplaySeeds([chain.tokenListChainId])[0]
  if (!seed) return undefined
  for (const catalog of catalogs) {
    const token = findSwapTokenForDisplaySeed(catalog, seed)
    if (token) return token
  }
  return seed
}

export function buildInitialSwapCatalogPlan(options: SwapInitialCatalogOptions) {
  const enabled = getSwapDisplayChains(options.enabledChains)
  const explicitDestination =
    getSwapCatalogChainForAsset(options.destinationAssetId) ??
    getSwapChainCatalog().find(chain => chain.apiChainId === options.destinationApiChainId)
  const preferredAccountChain = options.enabledChains?.find(
    chain => chain.id === options.defaultSourceChainId
  )
  const preferredSource = preferredAccountChain
    ? getSwapDisplayChains([preferredAccountChain])[0]
    : undefined
  const source =
    (isSwapAssetOnEnabledChain(options.sourceAssetId, options.enabledChains)
      ? getSwapCatalogChainForAsset(options.sourceAssetId)
      : undefined) ??
    enabled.find(
      chain =>
        chain.apiChainId === getSwapCatalogChainForAsset(options.savedSourceAssetId)?.apiChainId
    ) ??
    preferredSource ??
    enabled.find(chain => chain.blockchain === 'zec') ??
    enabled.find(chain => chain.blockchain === 'eth') ??
    enabled[0]
  if (!source) return { sourceChainIds: [], destinationChainIds: [] }
  const savedDestination =
    options.savedSourceAssetId &&
    getSwapCatalogChainForAsset(options.savedSourceAssetId)?.apiChainId === source.apiChainId
      ? getSwapCatalogChainForAsset(options.savedDestinationAssetId)
      : undefined
  const target =
    explicitDestination ??
    savedDestination ??
    (source.walletFamily === 'evm'
      ? undefined
      : (enabled.find(chain => chain.blockchain === 'eth') ??
        enabled.find(chain => chain.apiChainId !== source.apiChainId)))
  return {
    sourceChainIds: [source.tokenListChainId],
    destinationChainIds:
      target && target.apiChainId !== source.apiChainId ? [target.tokenListChainId] : []
  }
}

export function mergeTokenCatalogs(
  ...catalogs: readonly (readonly RheaSwapToken[])[]
): readonly RheaSwapToken[] {
  const tokens = new Map<string, RheaSwapToken>()
  for (const catalog of catalogs) {
    for (const token of catalog) {
      if (isDeprecatedIntentsToken(token)) continue
      const address = /^[1-9]\d*$/.test(token.rheaChainId)
        ? token.rheaAddress.toLowerCase()
        : token.rheaAddress
      const key = `${token.rheaChainId}:${address}:${token.assetId}:${token.decimals}:${token.isNative}`
      const previous = tokens.get(key)
      if (previous && !previous.isDisplaySeed && token.isDisplaySeed) continue
      tokens.set(key, token)
    }
  }
  const values = [...tokens.values()]
  const merged = values.filter(
    token => !token.isDisplaySeed || !findSwapTokenForDisplaySeed(values, token)
  )
  const first = catalogs[0]
  if (first?.length === merged.length && merged.every((token, index) => token === first[index])) {
    return first
  }
  return Object.freeze(merged)
}

export function findSwapTokenInCatalog(
  catalog: readonly RheaSwapToken[],
  token: RheaSwapToken
): RheaSwapToken | undefined {
  return catalog.find(candidate => isSameSwapTokenRouteIdentity(candidate, token))
}

export function findSwapTokenForDisplaySeed(
  catalog: readonly RheaSwapToken[],
  seed: RheaSwapToken
): RheaSwapToken | undefined {
  if (!seed.isDisplaySeed) return findSwapTokenInCatalog(catalog, seed)
  return catalog.find(
    candidate =>
      !candidate.isDisplaySeed &&
      candidate.tokenListChainId === seed.tokenListChainId &&
      candidate.rheaChainId === seed.rheaChainId &&
      candidate.assetId === seed.assetId &&
      candidate.decimals === seed.decimals &&
      candidate.isNative === seed.isNative &&
      (seed.isNative ||
        candidate.contractAddress?.toLowerCase() === seed.contractAddress?.toLowerCase())
  )
}

export function mergeSelectedSwapSourceCatalog(
  current: readonly RheaSwapToken[],
  selectorCatalog: readonly RheaSwapToken[],
  selected: RheaSwapToken
): readonly RheaSwapToken[] {
  return mergeTokenCatalogs(
    current,
    selectorCatalog.filter(token => token.tokenListChainId === selected.tokenListChainId),
    [selected]
  )
}

export function readCachedTokenCatalogByChain(
  direction: 'from' | 'cross-chain-to',
  chainIds: readonly number[]
): readonly RheaSwapToken[] {
  if (DEFAULT_NETWORK === 'testnet') return getSwapCatalogDisplaySeeds(chainIds)
  return mergeTokenCatalogs(
    ...chainIds.map(
      chainId =>
        rheaSwapClient.readCachedTokens({ direction, tokenListChainIds: [chainId] })?.tokens ?? []
    )
  )
}

export async function prewarmInitialSwapCatalog(options: SwapInitialCatalogOptions): Promise<void> {
  if (DEFAULT_NETWORK === 'testnet') return
  const plan = buildInitialSwapCatalogPlan(options)
  const requests = [
    ...plan.sourceChainIds.map(chainId => ({ direction: 'from' as const, chainId })),
    ...plan.destinationChainIds.map(chainId => ({ direction: 'cross-chain-to' as const, chainId }))
  ]
  await Promise.all(
    requests.map(async ({ direction, chainId }) => {
      if (readCachedTokenCatalogByChain(direction, [chainId]).length > 0) return
      try {
        await rheaSwapClient.listTokens({ direction, tokenListChainIds: [chainId] })
      } catch {
        // Opening Swap can retry a failed background prewarm.
      }
    })
  )
}

export async function loadTokenCatalogByChain(
  direction: 'from' | 'cross-chain-to',
  chainIds: readonly number[],
  refresh: boolean,
  onTokens: (tokens: readonly RheaSwapToken[]) => void,
  isCancelled: () => boolean,
  client: Pick<typeof rheaSwapClient, 'listTokens'> &
    Partial<Pick<typeof rheaSwapClient, 'readCachedTokens'>> = rheaSwapClient,
  options: { readonly requireComplete?: boolean } = {}
): Promise<readonly RheaSwapToken[]> {
  if (DEFAULT_NETWORK === 'testnet') {
    const tokens = getSwapCatalogDisplaySeeds(chainIds)
    if (!isCancelled()) onTokens(tokens)
    return tokens
  }
  const requestId = createDebugRequestId(`swap-catalog-${direction}`)
  const startedAt = performance.now()
  const uniqueChainIds = [...new Set(chainIds)]
  const completed = new Map<number, readonly RheaSwapToken[]>()
  const pendingChainIds = uniqueChainIds.filter(chainId => {
    const cached = client.readCachedTokens?.({ direction, tokenListChainIds: [chainId] })
    if (!cached) return true
    const available = mergeTokenCatalogs(
      cached.tokens.filter(token => token.tokenListChainId === chainId)
    )
    if (cached.tokens.length > 0 && available.length === 0) return true
    completed.set(chainId, available)
    if (!isCancelled() && available.length > 0) onTokens(available)
    return refresh
  })
  let cursor = 0
  const worker = async () => {
    while (!isCancelled() && cursor < pendingChainIds.length) {
      const chainId = pendingChainIds[cursor++]
      try {
        const available = await retrySwapRead(
          async () => {
            const result = await traceDebugStage(requestId, `list-chain-${chainId}`, () =>
              client.listTokens({ direction, tokenListChainIds: [chainId] }, { refresh })
            )
            const onChain = result.tokens.filter(token => token.tokenListChainId === chainId)
            if (
              (result.failedChainIds.includes(chainId) &&
                (options.requireComplete || onChain.length === 0)) ||
              (result.tokens.length > 0 && !onChain.length)
            ) {
              throw new Error(`RHEA Swap token catalog is unavailable for chain ${chainId}`)
            }
            return mergeTokenCatalogs(onChain)
          },
          () => !isCancelled(),
          () => true
        )
        completed.set(chainId, available)
        if (!isCancelled() && available.length > 0) onTokens(available)
      } catch (error) {
        if (!isCancelled()) console.error(error)
      }
    }
  }
  // Source and destination loaders run together with at most four requests total.
  await Promise.all(Array.from({ length: Math.min(2, pendingChainIds.length) }, worker))
  const tokens = mergeTokenCatalogs(...uniqueChainIds.map(chainId => completed.get(chainId) ?? []))
  logDebugTiming(requestId, `complete chains=${chainIds.length} tokens=${tokens.length}`, startedAt)
  return tokens
}
