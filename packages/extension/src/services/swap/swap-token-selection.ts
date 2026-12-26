import { isZecToken, type SwapToken } from '@/services/swap/intents/intents-api'
import { resolveIntentsWalletAsset } from '@/services/tokens/intents-wallet-assets'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { ChainDefinition } from '@/core/chains/registry'
import type { SavedSwapTokenSelection } from '@/store/swap-store'
import { getSwapDisplayChains, getSwapCatalogDisplaySeeds } from './swap-catalog-loading'
import { EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID } from '@/config/asset-market-assets'
import { getEvmNetworkConfigs } from '@/config/networks'
import { resolveRheaSwapCanonicalAssetId, type RheaSwapToken } from '@/services/swap/rhea'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { ManagedTokenRow } from '@/services/tokens/managed-token-list'
import {
  toManagedEvmSwapToken,
  toWalletEvmQuoteToken
} from '@/services/tokens/token-address-discovery'
import { swapTokenBalanceKey } from './swap-page-model'

function managedAssetId(token: RheaSwapToken): string | null {
  if (token.isNative) return null
  if (/^[1-9]\d*$/.test(token.rheaChainId)) {
    const address = token.rheaAddress.toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(address) || /^0x0{40}$/.test(address)) return null
    return `eip155:${token.rheaChainId}/erc20:${address}`
  }
  return (
    resolveIntentsWalletAsset({ ...token, contractAddress: token.rheaAddress }, DEFAULT_NETWORK)
      ?.assetId ?? null
  )
}

export function filterManuallyHiddenSwapTokens(
  tokens: readonly RheaSwapToken[],
  hiddenAssetIds: ReadonlySet<string>
): readonly RheaSwapToken[] {
  if (hiddenAssetIds.size === 0) return tokens
  return tokens.filter(token => {
    if (hiddenAssetIds.has(token.assetId)) return false
    const managedId = managedAssetId(token)
    return !managedId || !hiddenAssetIds.has(managedId)
  })
}

function isNativeToken(token: SwapToken): boolean {
  return (
    ('isNative' in token && token.isNative === true) ||
    (!token.contractAddress &&
      ((token.blockchain === 'eth' && token.symbol === 'ETH') ||
        (token.blockchain === 'zec' && token.symbol === 'ZEC')))
  )
}

export function getDefaultSwapSourceAssetId(tokens: readonly SwapToken[]): string | undefined {
  return (
    tokens.find(token => token.blockchain === 'zec' && isNativeToken(token)) ??
    tokens.find(token => token.blockchain === 'eth' && isNativeToken(token)) ??
    tokens.find(isNativeToken) ??
    tokens[0]
  )?.assetId
}

export interface ResolvedSwapTokenSelection<T extends SwapToken = SwapToken> {
  readonly tokenIn: T | null
  readonly tokenOut: T | null
}

export function resolveSwapApprovalTokenPair<Token extends SwapToken>(input: {
  readonly sourceAssetId: string
  readonly destinationAssetId: string
  readonly sourceTokens: readonly Token[]
  readonly destinationTokens: readonly Token[]
}): { tokenIn: Token; tokenOut: Token } | null {
  const { sourceAssetId, destinationAssetId, sourceTokens, destinationTokens } = input
  if (!sourceAssetId || sourceAssetId === destinationAssetId) return null
  const tokenIn = sourceTokens.find(token => token.assetId === sourceAssetId)
  const tokenOut = destinationTokens.find(token => token.assetId === destinationAssetId)
  return tokenIn && tokenOut ? { tokenIn, tokenOut } : null
}

export function getNativeEvmSwapDisplayId(token: SwapToken): string | null {
  if (token.contractAddress) return null
  const canonicalId = resolveRheaSwapCanonicalAssetId(token.assetId)
  const chainId = canonicalId?.split('/')[0]
  const network = getEvmNetworkConfigs('mainnet').find(network => network.chainId === chainId)
  if (!network) return null
  const nativeId = `${network.chainId}/slip44:${network.nativeCurrency.slip44Reference}`
  return canonicalId === nativeId ? nativeId : null
}

export function deduplicateNativeEvmSwapDisplayRows(
  tokens: readonly SwapToken[],
  tokenKey: (token: SwapToken) => string,
  selectedKey?: string
): readonly SwapToken[] {
  const displayRows: SwapToken[] = []
  const shownNative = new Map<string, number>()
  for (const token of tokens) {
    const displayId = getNativeEvmSwapDisplayId(token)
    const priorIndex = displayId ? shownNative.get(displayId) : undefined
    if (priorIndex === undefined) {
      if (displayId) shownNative.set(displayId, displayRows.length)
      displayRows.push(token)
    } else if (selectedKey !== undefined && tokenKey(token) === selectedKey) {
      displayRows[priorIndex] = token
    }
  }
  return displayRows
}

export type TokenSearchFields = Readonly<{
  symbol?: string
  name?: string
  contractAddress?: string | null
  assetId?: string
  searchTerms?: readonly string[]
}>

export function createSwapPickerAdapter({
  balances,
  tokenKey,
  priceForToken,
  previousOrder,
  defaultOrder
}: {
  readonly balances?: ReadonlyMap<string, string>
  readonly tokenKey: (token: SwapToken) => string
  readonly priceForToken: (token: SwapToken, key: string) => string | number | undefined
  readonly previousOrder?: ReadonlyMap<string, number>
  readonly defaultOrder?: ReadonlyMap<string, number>
}) {
  const balance = (token: SwapToken) => {
    const key = tokenKey(token)
    return {
      token,
      symbol: token.symbol,
      decimals: token.decimals,
      isNative: isNativeToken(token),
      pinned: isZecToken(token),
      amount: balances?.get(swapTokenBalanceKey(token)),
      priceUsd: priceForToken(token, key),
      previousIndex: previousOrder?.get(key) ?? Infinity,
      defaultIndex: defaultOrder?.get(key) ?? Infinity
    }
  }
  type Entry = ReturnType<typeof balance>
  const compareTies = (left: Entry, right: Entry) => {
    if (left.amount === undefined && right.amount !== undefined) return 1
    if (right.amount === undefined && left.amount !== undefined) return -1
    if (left.previousIndex !== right.previousIndex) return left.previousIndex - right.previousIndex
    if (left.defaultIndex !== right.defaultIndex) return left.defaultIndex - right.defaultIndex
    return (
      left.symbol.localeCompare(right.symbol) ||
      left.token.blockchain.localeCompare(right.token.blockchain) ||
      left.token.assetId.localeCompare(right.token.assetId)
    )
  }
  return {
    balance,
    compareTies: balances || previousOrder || defaultOrder ? compareTies : undefined
  }
}

/** "All" stays on the curated list. A selected chain or a search uses the loaded catalog. */
export function selectSwapCatalogCandidates<T>(input: {
  readonly tokens: readonly T[]
  readonly defaultTokens?: readonly T[]
  readonly blockchain: string
  readonly searching: boolean
}): readonly T[] {
  if (input.searching || input.blockchain !== 'all') return input.tokens
  return input.defaultTokens ?? input.tokens
}

export function filterTokenPickerRows<Row>(
  rows: readonly Row[],
  network: string,
  search: string,
  adapter: Readonly<{
    chainId: (row: Row) => string
    matchesNetwork?: (row: Row, network: string) => boolean
    searchFields: (row: Row) => TokenSearchFields
  }>
): readonly Row[] {
  const candidates =
    network === 'all'
      ? rows
      : rows.filter(
          row => adapter.matchesNetwork?.(row, network) ?? adapter.chainId(row) === network
        )
  if (!search.trim()) return candidates
  return candidates
    .map(row => ({ row, rank: rankTokenSearchFields(adapter.searchFields(row), search) }))
    .filter(({ rank }) => rank < 99)
    .sort((left, right) => left.rank - right.rank)
    .map(({ row }) => row)
}

export function rankTokenSearchFields(token: TokenSearchFields, search: string): number {
  const query = search.trim().toLowerCase()
  if (!query) return 0
  if (token.contractAddress?.toLowerCase() === query) return 0
  if (query.startsWith('0x')) {
    return token.searchTerms?.some(term => term.toLowerCase() === query) ? 0 : 99
  }
  if (token.symbol?.toLowerCase() === query) return 1
  if (token.name?.toLowerCase() === query) return 2
  const terms = [token.assetId, ...(token.searchTerms ?? [])]
    .filter((term): term is string => Boolean(term))
    .map(term => term.toLowerCase())
  if (terms.includes(query)) return 3
  if (
    token.symbol?.toLowerCase().startsWith(query) ||
    token.name?.toLowerCase().startsWith(query)
  ) {
    return 4
  }
  if (terms.some(term => term.startsWith(query))) return 5
  if (token.symbol?.toLowerCase().includes(query) || token.name?.toLowerCase().includes(query)) {
    return 6
  }
  return terms.some(term => term.includes(query)) ? 7 : 99
}

export function createSwapTokenPreferenceScope(
  walletId: string | null,
  accountId: string | null,
  network?: string
): string | null {
  return walletId && accountId ? [network, walletId, accountId].filter(Boolean).join(':') : null
}

export function isRheaSwapPickerToken(token: SwapToken): token is RheaSwapToken {
  return (
    'rheaChainId' in token &&
    typeof token.rheaChainId === 'string' &&
    'rheaAddress' in token &&
    typeof token.rheaAddress === 'string' &&
    'tokenListChainId' in token &&
    typeof token.tokenListChainId === 'number' &&
    'decimals' in token &&
    typeof token.decimals === 'number' &&
    'isNative' in token &&
    typeof token.isNative === 'boolean' &&
    'sources' in token &&
    Array.isArray(token.sources)
  )
}

export function isSameSwapAsset(assetId: string, preferredId?: string | null): boolean {
  if (assetId === preferredId) return true
  if (!preferredId) return false
  const canonical = resolveRheaSwapCanonicalAssetId(assetId)
  return Boolean(canonical && canonical === resolveRheaSwapCanonicalAssetId(preferredId))
}

function tokenIsNative(token: SwapToken | null | undefined): boolean {
  return Boolean(token && 'isNative' in token && token.isNative === true)
}

/**
 * Same protocol asset with a known native flag on both sides is one holding
 * only when the flags match. A missing flag keeps the asset-id comparison.
 */
export function isSameSwapHolding(
  left: SwapToken | null | undefined,
  right: SwapToken | null | undefined
): boolean {
  if (!left || !right || !isSameSwapAsset(left.assetId, right.assetId)) return false
  const leftNative = 'isNative' in left ? left.isNative : undefined
  const rightNative = 'isNative' in right ? right.isNative : undefined
  if (typeof leftNative !== 'boolean' || typeof rightNative !== 'boolean') return true
  return leftNative === rightNative
}

export function isSameSavedSwapHolding(selection: SavedSwapTokenSelection | undefined): boolean {
  if (!selection?.tokenInId || !selection.tokenOutId) return false
  if (!isSameSwapAsset(selection.tokenInId, selection.tokenOutId)) return false
  if (selection.tokenInNative === undefined || selection.tokenOutNative === undefined) return true
  return selection.tokenInNative === selection.tokenOutNative
}

const NEAR_WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'

function isNearWrapSavedAsset(assetId: string | null | undefined): boolean {
  return typeof assetId === 'string' && isSameSwapAsset(assetId, NEAR_WRAP_PROTOCOL_ASSET_ID)
}

function withoutSavedSwapDestination(selection: SavedSwapTokenSelection): SavedSwapTokenSelection {
  return {
    ...selection,
    tokenOutId: null,
    tokenOutSymbol: undefined,
    tokenOutNative: undefined
  }
}

/** Private swap has one confidential NEAR balance, so NEAR and wNEAR cannot both stay selected. */
export function presentSharedSwapPair(
  selection: SavedSwapTokenSelection,
  shieldSwapSelected: boolean
): SavedSwapTokenSelection {
  if (!shieldSwapSelected && isSameSavedSwapHolding(selection)) {
    return withoutSavedSwapDestination(selection)
  }
  if (
    shieldSwapSelected &&
    isNearWrapSavedAsset(selection.tokenInId) &&
    isNearWrapSavedAsset(selection.tokenOutId)
  ) {
    return withoutSavedSwapDestination(selection)
  }
  return selection
}

export function matchesSavedSwapHolding(
  token: SwapToken | null | undefined,
  assetId: string | null | undefined,
  isNative: boolean | undefined
): boolean {
  if (!assetId) return true
  if (!token || !isSameSwapAsset(token.assetId, assetId)) return false
  if (isNative === undefined) return true
  return tokenIsNative(token) === isNative
}

export function shouldClearSameSwapAssetPair(
  tokenIn: RheaSwapToken | null,
  tokenOut: RheaSwapToken | null,
  allowSameZecAssetPair: boolean
): boolean {
  if (!tokenIn || !tokenOut) return false
  if (tokenIn.assetId !== tokenOut.assetId || tokenIn.isNative !== tokenOut.isNative) return false
  if (allowSameZecAssetPair && isZecToken(tokenIn) && tokenOut.sources.includes('near-intents')) {
    return false
  }
  return true
}

export function resolveSharedSwapPair(
  saved: SavedSwapTokenSelection | undefined,
  enabledChains: readonly ChainDefinition[] | undefined
): SavedSwapTokenSelection {
  const enabled = getSwapDisplayChains(enabledChains)
  const seeds = getSwapCatalogDisplaySeeds(enabled.map(chain => chain.tokenListChainId))
  const defaultPair = resolveSwapTokenSelection({
    tokens: seeds,
    walletSourceTokens: [],
    allowUnownedDefaultSource: true,
    enabledChains
  })
  const tokenInId = saved?.tokenInId ?? defaultPair?.tokenIn?.assetId ?? null
  const tokenOutId = saved?.tokenOutId ?? defaultPair?.tokenOut?.assetId ?? null
  const symbol = (id: string | null) => findSavedSwapToken(seeds, id)?.symbol
  return {
    tokenInId,
    tokenOutId,
    tokenInSymbol: saved?.tokenInSymbol ?? symbol(tokenInId),
    tokenOutSymbol: saved?.tokenOutSymbol ?? symbol(tokenOutId),
    ...(saved?.tokenInNative === undefined ? {} : { tokenInNative: saved.tokenInNative }),
    ...(saved?.tokenOutNative === undefined ? {} : { tokenOutNative: saved.tokenOutNative })
  }
}

export function getSavedSwapDestinationAssetId(
  selection: SavedSwapTokenSelection | undefined,
  sourceAssetId: string | null | undefined = selection?.tokenInId
): string | undefined {
  if (!selection?.tokenOutId) return undefined
  const sourceId = sourceAssetId ?? selection.tokenInId
  if (!sourceId || !isSameSwapAsset(selection.tokenOutId, sourceId)) return selection.tokenOutId
  const sourceNative = sourceId === selection.tokenInId ? selection.tokenInNative : undefined
  if (
    sourceNative !== undefined &&
    selection.tokenOutNative !== undefined &&
    sourceNative !== selection.tokenOutNative
  ) {
    return selection.tokenOutId
  }
  return undefined
}

export function findSavedSwapToken<T extends SwapToken>(
  tokens: readonly T[],
  assetId?: string | null,
  isNative?: boolean
): T | undefined {
  if (!assetId) return undefined
  const matches = tokens.filter(
    token => token.assetId === assetId || isSameSwapAsset(token.assetId, assetId)
  )
  const exact =
    isNative === undefined ? matches[0] : matches.find(token => tokenIsNative(token) === isNative)
  if (exact) return exact
  if (isNative !== undefined && matches.length > 0) return undefined

  const evmAsset = /^eip155:([1-9]\d*)\/erc20:(0x[0-9a-f]{40})$/i.exec(assetId)
  if (!evmAsset) return undefined
  const [, chain, contract] = evmAsset
  return tokens.find(
    token =>
      getSwapTokenEvmChainId(token) === `eip155:${chain}` &&
      token.contractAddress?.toLowerCase() === contract.toLowerCase()
  )
}

export function resolveNativeShieldDestination<T extends SwapToken>(input: {
  readonly tokens: readonly T[]
  readonly currentAssetId?: string
  readonly requestedAssetId: string | null
  readonly savedAssetId?: string | null
  readonly restoring: boolean
  readonly catalogSettled: boolean
  readonly portfolioSettled: boolean
  readonly restrictedDestinations: boolean
}): T | undefined {
  const { tokens, currentAssetId, requestedAssetId, savedAssetId } = input
  const canFallback = input.catalogSettled && input.portfolioSettled
  if (input.restoring) {
    const preferred = findSavedSwapToken(tokens, requestedAssetId ?? savedAssetId)
    if (preferred || !canFallback) return preferred
  }
  const current = findSavedSwapToken(tokens, currentAssetId)
  if (current || !canFallback) return current
  if (input.restrictedDestinations) return tokens[0]
  return tokens.find(token => token.blockchain === 'eth' && isNativeToken(token)) ?? tokens[0]
}

export function resolveSavedWalletSwapToken(
  assetId: string | null | undefined,
  portfolio: PortfolioReadModel | null,
  managedAssets: readonly ManagedTokenRow[],
  hiddenAssetIds: ReadonlySet<string>
) {
  if (!assetId?.startsWith('eip155:') || hiddenAssetIds.has(assetId)) return null
  const managed = managedAssets.find(asset => asset.assetId === assetId)
  const owned = portfolio?.assets.find(asset => asset.asset.id === assetId)
  return (
    (owned && toWalletEvmQuoteToken(owned)) ?? (managed ? toManagedEvmSwapToken(managed) : null)
  )
}

export function shouldWaitForSwapDestination(input: {
  readonly loading: boolean
  readonly savedDestinationAssetId?: string | null
  readonly resolvedDestinationAssetId?: string | null
}): boolean {
  return (
    input.loading &&
    (!input.savedDestinationAssetId ||
      input.resolvedDestinationAssetId !== input.savedDestinationAssetId)
  )
}

function findDefaultDestination<T extends SwapToken>(
  tokenIn: SwapToken,
  tokens: readonly T[],
  walletSourceTokens: readonly SwapToken[],
  enabledBlockchains: readonly string[],
  preferStableDestination = false
): T | null {
  const destinations = tokens.filter(token => !isSameSwapHolding(token, tokenIn))
  if (tokenIn.blockchain === 'zec' && enabledBlockchains.includes('eth')) {
    const ethereum = destinations.find(token => token.blockchain === 'eth' && isNativeToken(token))
    if (ethereum) return ethereum
  }
  if (preferStableDestination || tokenIn.blockchain !== 'zec') {
    const sameChain = destinations.filter(token => token.blockchain === tokenIn.blockchain)
    const chain = getSwapTokenEvmChainId(tokenIn)
    const stableAssetId = chain ? EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID[chain] : undefined
    const preferred =
      tokenIn.symbol.toUpperCase() === 'USDC'
        ? sameChain.find(isNativeToken)
        : (sameChain.find(token => token.assetId === stableAssetId) ??
          sameChain.find(token => token.symbol.toUpperCase() === 'USDC'))
    if (preferred) return preferred
  }
  const walletSourceIds = new Set(walletSourceTokens.map(token => token.assetId))
  for (const blockchain of [tokenIn.blockchain, ...enabledBlockchains]) {
    if (!enabledBlockchains.includes(blockchain)) continue
    const onChain = destinations.filter(token => token.blockchain === blockchain)
    if (onChain.length === 0) continue
    return (
      onChain.find(isNativeToken) ??
      onChain.find(token => walletSourceIds.has(token.assetId)) ??
      onChain[0]
    )
  }
  return null
}

function getSwapTokenEvmChainId(token: SwapToken): string | undefined {
  if (
    'rheaChainId' in token &&
    typeof token.rheaChainId === 'string' &&
    /^\d+$/.test(token.rheaChainId)
  ) {
    return `eip155:${token.rheaChainId}`
  }
  return token.blockchain === 'eth' ? 'eip155:1' : undefined
}

export function getSwapDestinationTokens<T extends SwapToken>(
  tokenIn: SwapToken | null,
  sourceTokens: readonly T[],
  crossChainTokens: readonly T[]
): readonly T[] {
  const sameChainSources = tokenIn
    ? sourceTokens.filter(token => token.blockchain === tokenIn.blockchain)
    : sourceTokens
  // Native NEAR and wNEAR share assetId. SwapToken does not declare isNative.
  const holdingKey = (token: SwapToken): string =>
    `${token.assetId}:${'isNative' in token && token.isNative ? 'native' : ''}`
  const sameChainSourceIds = new Set(sameChainSources.map(holdingKey))
  const eligible = tokenIn
    ? [
        ...sameChainSources,
        ...crossChainTokens.filter(
          token =>
            token.blockchain === tokenIn.blockchain && !sameChainSourceIds.has(holdingKey(token))
        ),
        ...crossChainTokens.filter(token => token.blockchain !== tokenIn.blockchain)
      ]
    : [...sourceTokens, ...crossChainTokens]
  return [
    ...new Map(eligible.map(token => [`${token.blockchain}:${holdingKey(token)}`, token])).values()
  ]
}

export function resolveSwapTokenSelection<T extends SwapToken>(input: {
  readonly tokens: readonly T[]
  readonly walletSourceTokens: readonly T[]
  readonly sourceTokens?: readonly T[]
  readonly sameChainDestinationTokens?: readonly T[]
  readonly crossChainDestinationTokens?: readonly T[]
  readonly savedSelection?: SavedSwapTokenSelection
  readonly requestedSourceAssetId?: string | null
  readonly requestedDestinationAssetId?: string | null
  readonly selectedSourceAssetId?: string | null
  readonly preferredSourceAssetId?: string
  readonly preferredDestinationAssetId?: string
  readonly allowUnownedDefaultSource?: boolean
  readonly preferStableDestination?: boolean
  readonly preserveSavedSelection?: boolean
  readonly savedWalletSource?: T | null
  readonly savedWalletDestination?: T | null
  readonly enabledChains?: readonly ChainDefinition[]
}): ResolvedSwapTokenSelection<T> | null {
  const enabledBlockchains = getSwapDisplayChains(input.enabledChains).map(
    chain => chain.blockchain
  )
  const walletSourceTokens = input.walletSourceTokens.filter(token =>
    enabledBlockchains.includes(token.blockchain)
  )
  const defaultSourceTokens = input.allowUnownedDefaultSource
    ? (input.sourceTokens ?? input.tokens).filter(token =>
        enabledBlockchains.includes(token.blockchain)
      )
    : walletSourceTokens
  const destinationAssetId = input.requestedDestinationAssetId
  const sourceCandidates = destinationAssetId
    ? defaultSourceTokens.filter(token => token.assetId !== destinationAssetId)
    : defaultSourceTokens
  const requestedSource = (input.sourceTokens ?? input.tokens).find(
    token =>
      token.assetId === input.requestedSourceAssetId &&
      token.assetId !== destinationAssetId &&
      enabledBlockchains.includes(token.blockchain)
  )
  const selectedSource = (input.sourceTokens ?? input.tokens).find(
    token =>
      token.assetId === input.selectedSourceAssetId &&
      token.assetId !== destinationAssetId &&
      enabledBlockchains.includes(token.blockchain)
  )
  const savedSourceId = input.savedSelection?.tokenInId
  const eligibleSavedSources = (input.sourceTokens ?? input.tokens).filter(
    token => token.assetId !== destinationAssetId && enabledBlockchains.includes(token.blockchain)
  )
  const savedSourceNative = input.savedSelection?.tokenInNative
  const savedSource = input.preserveSavedSelection
    ? (findSavedSwapToken(eligibleSavedSources, savedSourceId, savedSourceNative) ??
      (input.savedWalletSource?.assetId === savedSourceId &&
      (savedSourceNative === undefined ||
        tokenIsNative(input.savedWalletSource) === savedSourceNative)
        ? input.savedWalletSource
        : undefined))
    : savedSourceId
      ? eligibleSavedSources.find(token =>
          matchesSavedSwapHolding(token, savedSourceId, savedSourceNative)
        )
      : undefined
  if (
    input.preserveSavedSelection &&
    savedSourceId &&
    !savedSource &&
    !selectedSource &&
    !requestedSource
  )
    return { tokenIn: null, tokenOut: null }
  if (!requestedSource && !selectedSource && !savedSource && defaultSourceTokens.length === 0) {
    return null
  }
  const defaultSourceAssetId = getDefaultSwapSourceAssetId(sourceCandidates)
  const tokenIn =
    selectedSource ??
    requestedSource ??
    savedSource ??
    sourceCandidates.find(token => token.assetId === input.preferredSourceAssetId) ??
    sourceCandidates.find(token => token.assetId === defaultSourceAssetId) ??
    (destinationAssetId ? null : defaultSourceTokens[0])
  const destinations = getSwapDestinationTokens(
    tokenIn,
    input.sameChainDestinationTokens ?? input.sourceTokens ?? input.tokens,
    input.crossChainDestinationTokens ?? input.tokens
  )
  const savedDestinationId =
    tokenIn && (savedSource === tokenIn || !savedSourceId)
      ? getSavedSwapDestinationAssetId(input.savedSelection, tokenIn.assetId)
      : undefined
  if (input.preserveSavedSelection && savedDestinationId && !destinationAssetId) {
    const savedDestination =
      findSavedSwapToken(destinations, savedDestinationId, input.savedSelection?.tokenOutNative) ??
      (input.savedWalletDestination?.assetId === savedDestinationId &&
      (input.savedSelection?.tokenOutNative === undefined ||
        tokenIsNative(input.savedWalletDestination) === input.savedSelection.tokenOutNative)
        ? input.savedWalletDestination
        : undefined)
    return Object.freeze({
      tokenIn,
      tokenOut:
        savedDestination && !isSameSwapHolding(savedDestination, tokenIn) ? savedDestination : null
    })
  }
  const tokenOut =
    destinations.find(token => token.assetId === destinationAssetId) ??
    (tokenIn
      ? (destinations.find(token => {
          const saved = input.savedSelection
          if (!saved?.tokenInId || !saved.tokenOutId) return false
          return (
            matchesSavedSwapHolding(tokenIn, saved.tokenInId, saved.tokenInNative) &&
            matchesSavedSwapHolding(token, saved.tokenOutId, saved.tokenOutNative) &&
            !isSameSwapHolding(token, tokenIn)
          )
        }) ??
        destinations.find(token => token.assetId === input.preferredDestinationAssetId) ??
        findDefaultDestination(
          tokenIn,
          destinations,
          defaultSourceTokens,
          enabledBlockchains,
          input.preferStableDestination
        ))
      : null)
  return Object.freeze({ tokenIn, tokenOut })
}
