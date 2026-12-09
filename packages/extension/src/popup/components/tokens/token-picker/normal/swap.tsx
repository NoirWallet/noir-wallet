import { startTransition, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { findAssetPrice } from '@/core/prices'
import { findCatalogPrice } from '@/core/prices/catalog-price-identity'
import { RHEA_SWAP_CHAIN_CATALOG, type RheaSwapToken } from '@/core/services/rhea-swap'
import { resolveRheaSwapCanonicalAssetId } from '@/core/services/rhea-swap/rhea-swap-asset-identity'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useManagedTokenCatalog } from '@/popup/hooks/useManagedTokenCatalog'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashBalanceReadStatus
} from '@/popup/hooks/usePortfolioSnapshot'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/popup/services/receive-targets-client'
import {
  getSwapCatalogDisplaySeeds,
  mergeTokenCatalogs,
  readCachedTokenCatalogByChain
} from '@/popup/services/swap-catalog-loading'
import {
  buildWalletSwapSourceBalances,
  swapTokenBalanceKey
} from '@/popup/services/swap-page-model'
import type { TokenSearchFields } from '@/popup/services/swap-token-selection'
import { filterManuallyHiddenSwapTokens } from '@/popup/services/swap-token-visibility'
import {
  findVerifiedRheaSwapToken,
  preferWalletEvmQuoteToken,
  toManagedEvmSwapToken,
  toWalletEvmQuoteToken,
  toWalletEvmSwapToken,
  type InspectedTokenAddress
} from '@/popup/services/token-address-discovery'
import { resolveAccountAvailableRaw } from '@/popup/services/transfer-availability'
import { isZecToken } from '@/popup/pages/swap/utils/helper'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSource, Network } from '@/types'
import { TokenPicker } from '../index'
import {
  listNormalSwapNetworks,
  normalSwapTokenAsset,
  normalSwapTokenKey,
  transparentZecAvailable,
  type NormalTokenPickerSelection
} from './model'

export interface NormalSwapPickerQuery {
  readonly executionMode: 'main' | 'private' | null
  readonly zcashFundingSource?: FundingSource
  readonly initialTokens: readonly RheaSwapToken[]
  readonly loadTokens: (
    filter: { readonly search: string; readonly network: string },
    onTokens: (tokens: readonly RheaSwapToken[]) => void,
    isCancelled: () => boolean
  ) => Promise<readonly RheaSwapToken[]>
  readonly filterTokens?: (tokens: readonly RheaSwapToken[]) => readonly RheaSwapToken[]
  readonly formatListSymbol?: (token: NearIntentsToken) => string
  readonly tokenSearchFields?: (token: NearIntentsToken) => TokenSearchFields
  readonly catalogDirection?: 'from' | 'cross-chain-to'
  readonly onScopeInvalidated?: () => void
  readonly onToken?: (token: RheaSwapToken) => void
}

export function SwapNormalPicker({
  selectedKey,
  excludeAssetId,
  swap,
  onSelect,
  emptyMessage
}: {
  readonly selectedKey?: string
  readonly excludeAssetId?: string
  readonly swap?: NormalSwapPickerQuery
  readonly onSelect: (selection: NormalTokenPickerSelection) => void
  readonly emptyMessage: string
}) {
  const ready = useTokenSelectorReady()
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks()
  const zcashBalance = useZcashBalance(network, walletId, accountId)
  const zcashBalanceStatus = useZcashBalanceReadStatus(network, walletId, accountId)
  const chainDefinitions = activeAccount?.networks
  const networks = useMemo(
    () => listNormalSwapNetworks(chainDefinitions?.map(item => item.chain)),
    [chainDefinitions]
  )
  const catalog = useNormalSwapCatalog(swap, selectedKey, {
    walletId,
    accountId,
    network,
    networks: networks.networks,
    zcashAvailable: transparentZecAvailable(zcashBalance),
    zcashPending: zcashBalanceStatus === 'loading' && zcashBalance == null,
    ready
  })
  const rows = useMemo(() => {
    const included = (token: RheaSwapToken) =>
      excludeAssetId === undefined || token.assetId !== excludeAssetId
    const toRow = (token: RheaSwapToken) =>
      normalSwapTokenAsset(token, {
        balance: swapDisplayedBalance(token, catalog),
        priceUsd: catalog.pricesByTokenKey?.get(normalSwapTokenKey(token)),
        formatListSymbol: swap?.formatListSymbol,
        tokenSearchFields: swap?.tokenSearchFields,
        zcashFundingSource: swap?.zcashFundingSource
      })
    return {
      rows: catalog.tokens.filter(included).map(toRow),
      defaultRows: catalog.defaultTokens.filter(included).map(toRow)
    }
  }, [
    catalog.balances,
    catalog.defaultTokens,
    catalog.portfolioPending,
    catalog.pricesByTokenKey,
    catalog.tokens,
    catalog.zcashPending,
    excludeAssetId,
    swap?.formatListSymbol,
    swap?.tokenSearchFields,
    swap?.zcashFundingSource
  ])
  const choose = (token: RheaSwapToken) => {
    swap?.onToken?.(token)
    onSelect({ key: normalSwapTokenKey(token), assetId: token.assetId })
  }
  return (
    <TokenPicker
      rows={rows.rows}
      defaultRows={rows.defaultRows}
      networks={networks.networks}
      unavailableNetworks={networks.unavailable}
      selectedKey={selectedKey}
      balancesHidden={balancesHidden}
      loading={!ready || catalog.loading}
      emptyMessage={emptyMessage}
      onFilterChange={catalog.onFilterChange}
      onSelect={row => {
        const token = catalog.tokens.find(item => normalSwapTokenKey(item) === row.key)
        if (token) choose(token)
      }}
      discovery={
        walletId && accountId
          ? {
              scopeKey: `${network}:${walletId}:${accountId}`,
              onAdded: (result: InspectedTokenAddress) => catalog.addDiscoveredToken(result, choose)
            }
          : undefined
      }
      status={
        catalog.error ? (
          <button
            type="button"
            onClick={catalog.retry}
            className="mt-2 flex items-center gap-1 text-xs text-primary"
          >
            <Icon icon="lucide:refresh-cw" width={14} height={14} /> Retry token search
          </button>
        ) : undefined
      }
    />
  )
}

function useNormalSwapCatalog(
  swap: NormalSwapPickerQuery | undefined,
  selectedKey: string | undefined,
  scope: {
    readonly walletId: string | null
    readonly accountId: string | null
    readonly network: Network
    readonly networks: readonly { readonly id: string; readonly disabledReason?: string }[]
    readonly zcashAvailable: string
    readonly zcashPending: boolean
    readonly ready: boolean
  }
) {
  const scopeInvalidated = useRef(false)
  const openingScope = useRef(
    (() => {
      const state = useWalletStore.getState()
      return {
        network: state.currentNetwork,
        walletId: state.currentWalletId,
        accountId: state.currentAccountId
      }
    })()
  )
  const [catalogTokens, setTokens] = useState<readonly RheaSwapToken[]>(swap?.initialTokens ?? [])
  const [filter, setFilter] = useState({ search: '', network: 'all' })
  const [loadingNetwork, setLoadingNetwork] = useState<string | null>(null)
  const [catalogErrorKey, setCatalogErrorKey] = useState<string | null>(null)
  const [retryRequest, setRetryRequest] = useState(0)
  const loadTokensRef = useRef(swap?.loadTokens)
  loadTokensRef.current = swap?.loadTokens
  const onScopeInvalidated = swap?.onScopeInvalidated
  useEffect(() => {
    const opening = openingScope.current
    const invalidate = () => {
      if (scopeInvalidated.current) return
      scopeInvalidated.current = true
      onScopeInvalidated?.()
    }
    const check = () => {
      const state = useWalletStore.getState()
      if (state.currentNetwork !== opening.network) return invalidate()
      if (
        (opening.walletId || opening.accountId) &&
        (state.currentWalletId !== opening.walletId || state.currentAccountId !== opening.accountId)
      )
        invalidate()
    }
    const onAccountContextChanged = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (
        typeof message === 'object' &&
        message !== null &&
        (message as { type?: unknown }).type === 'ACCOUNT_CONTEXT_CHANGED'
      )
        invalidate()
    }
    const unsubscribe = useWalletStore.subscribe(check)
    chrome.runtime.onMessage.addListener(onAccountContextChanged)
    check()
    return () => {
      unsubscribe()
      chrome.runtime.onMessage.removeListener(onAccountContextChanged)
    }
  }, [onScopeInvalidated])
  const chainIds = useMemo(() => {
    const configured = scope.networks.flatMap(item => {
      if (item.disabledReason) return []
      const chain = RHEA_SWAP_CHAIN_CATALOG.find(candidate => candidate.blockchain === item.id)
      return chain ? [chain.tokenListChainId] : []
    })
    const ids =
      configured.length > 0 ? configured : catalogTokens.map(token => token.tokenListChainId)
    return [...new Set(ids)].sort((left, right) => left - right)
  }, [catalogTokens, scope.networks])
  const catalogDirection = swap?.catalogDirection
  useEffect(() => {
    if (!catalogDirection || chainIds.length === 0) return
    const cached = readCachedTokenCatalogByChain(catalogDirection, chainIds)
    if (cached.length > 0)
      startTransition(() => setTokens(current => mergeTokenCatalogs(current, cached)))
  }, [catalogDirection, chainIds])
  const managed = useManagedTokenCatalog({
    network: scope.network,
    walletId: scope.walletId,
    accountId: scope.accountId
  })
  const executionMode = swap?.executionMode
  const portfolio = usePortfolioSnapshot(scope.walletId, scope.accountId, {
    enabled: executionMode !== null && executionMode !== undefined
  })
  const [receiveTargets, setReceiveTargets] = useState<AdditionalReceiveTargetsView | null>(null)
  useEffect(() => {
    if (!scope.walletId || !scope.accountId) return
    let cancelled = false
    void receiveTargetsClient
      .getAdditionalTargets({ keyDomainId: scope.walletId, accountId: scope.accountId })
      .then(targets => {
        if (!cancelled) setReceiveTargets(targets)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [scope.walletId, scope.accountId])
  const accountPortfolio =
    portfolio.model?.scope.keyDomainId === scope.walletId &&
    portfolio.model.scope.accountId === scope.accountId
      ? portfolio.model
      : null
  const portfolioPending =
    executionMode != null && accountPortfolio === null && portfolio.status !== 'ready'
  const merged = useMemo(() => {
    const configured = new Set(chainIds)
    const defaultRoutes = new Set<string>()
    const catalog = catalogTokens.filter(token => !token.isDisplaySeed)
    const byRoute = new Map<string, RheaSwapToken>()
    for (const token of catalog) {
      const route = swapAssetRoute(token)
      if (!byRoute.has(route)) byRoute.set(route, token)
    }
    const held: RheaSwapToken[] = []
    if (accountPortfolio && executionMode) {
      for (const asset of accountPortfolio.assets) {
        if (!asset.asset.chainId.startsWith('eip155:')) continue
        try {
          if (BigInt(resolveAccountAvailableRaw(asset.balance, executionMode)) <= 0n) continue
        } catch {
          continue
        }
        const walletToken = toWalletEvmQuoteToken(asset)
        if (!walletToken || !configured.has(walletToken.tokenListChainId)) continue
        const route = swapAssetRoute(walletToken)
        defaultRoutes.add(route)
        const preferred = preferWalletEvmQuoteToken(asset, byRoute.get(route))
        if (!preferred || byRoute.get(route) === preferred) continue
        held.push(preferred)
        byRoute.set(route, preferred)
      }
    }
    const managedTokens = managed.rows.flatMap(asset => {
      const token = toManagedEvmSwapToken(asset)
      if (!token || !configured.has(token.tokenListChainId)) return []
      const route = swapAssetRoute(token)
      defaultRoutes.add(route)
      if (byRoute.has(route)) return []
      byRoute.set(route, token)
      return [token]
    })
    const seeds = [
      ...catalogTokens.filter(token => token.isDisplaySeed),
      ...getSwapCatalogDisplaySeeds(chainIds)
    ].flatMap(seed => {
      const route = swapAssetRoute(seed)
      if (byRoute.has(route)) return []
      byRoute.set(route, seed)
      return [seed]
    })
    return {
      tokens: mergeTokenCatalogs(catalog, held, managedTokens, seeds),
      defaultRoutes
    }
  }, [accountPortfolio, catalogTokens, chainIds, executionMode, managed.rows])
  const visibleTokens = useMemo(
    () =>
      !managed.ready
        ? merged.tokens.filter(token => token.isNative)
        : filterManuallyHiddenSwapTokens(merged.tokens, managed.hiddenAssetIds),
    [managed.hiddenAssetIds, managed.ready, merged.tokens]
  )
  const tokens = useMemo(
    () => swap?.filterTokens?.(visibleTokens) ?? visibleTokens,
    [swap, visibleTokens]
  )
  const scopedTargets =
    receiveTargets?.keyDomainId === scope.walletId && receiveTargets.accountId === scope.accountId
      ? receiveTargets
      : null
  const balances = useMemo(
    () =>
      executionMode
        ? buildWalletSwapSourceBalances({
            tokens,
            portfolio: portfolio.model,
            receiveTargets: scopedTargets,
            zcashAvailable: scope.zcashAvailable,
            evmExecutionMode: executionMode
          })
        : undefined,
    [executionMode, portfolio.model, scope.zcashAvailable, scopedTargets, tokens]
  )
  const prices = useAssetPrices(scope.network)
  const pricesByTokenKey = useMemo(() => {
    if (!prices || !balances) return undefined
    const displayPrices = new Map<string, string>()
    const zecAssetId = resolveRheaSwapCanonicalAssetId(ZEC_ZCASH_ASSET, scope.network)
    for (const token of tokens) {
      const pending = isZecToken(token) ? scope.zcashPending : portfolioPending
      if (pending || !balances.has(swapTokenBalanceKey(token))) continue
      const evmChainId = /^[1-9]\d*$/.test(token.rheaChainId) ? `eip155:${token.rheaChainId}` : null
      const assetId = isZecToken(token)
        ? zecAssetId
        : evmChainId
          ? accountPortfolio?.assets.find(
              ({ asset, metadata }) =>
                asset.chainId === evmChainId &&
                metadata.decimals === token.decimals &&
                (token.isNative
                  ? asset.kind === 'native'
                  : asset.namespace === 'erc20' &&
                    asset.reference === token.contractAddress?.toLowerCase())
            )?.asset.id
          : resolveRheaSwapCanonicalAssetId(token.assetId, scope.network)
      const price =
        (assetId ? findAssetPrice(prices, assetId) : null) ??
        findCatalogPrice(prices, token, scope.network)
      if (price) displayPrices.set(normalSwapTokenKey(token), price.priceUsd)
    }
    return displayPrices
  }, [
    accountPortfolio,
    balances,
    portfolioPending,
    prices,
    scope.network,
    scope.zcashPending,
    tokens
  ])
  const catalogEnabled = swap !== undefined && scope.ready
  const loadedNetworks = useRef(new Set<string>())
  useEffect(() => {
    const requestKey = `${filter.network}:${filter.search}`
    if (
      !catalogEnabled ||
      scopeInvalidated.current ||
      (!filter.search && filter.network === 'all') ||
      loadedNetworks.current.has(filter.network)
    ) {
      setLoadingNetwork(null)
      return
    }
    let cancelled = false
    setLoadingNetwork(filter.network)
    setCatalogErrorKey(null)
    let received = false
    const returnedNetworks = new Set<string>()
    const accept = (next: readonly RheaSwapToken[]) => {
      if (cancelled || scopeInvalidated.current) return
      received = true
      for (const token of next) {
        if (!token.isDisplaySeed) returnedNetworks.add(token.blockchain)
      }
      if (next.length === 0) return
      startTransition(() => setTokens(current => mergeTokenCatalogs(current, next)))
    }
    void loadTokensRef
      .current?.(filter, accept, () => cancelled || scopeInvalidated.current)
      .then(next => {
        if (cancelled || scopeInvalidated.current || !next) return
        if (!received) accept(next)
        for (const returned of returnedNetworks) loadedNetworks.current.add(returned)
        const enabled = scope.networks.filter(option => !option.disabledReason)
        if (
          filter.network === 'all' &&
          enabled.length > 0 &&
          enabled.every(option => returnedNetworks.has(option.id))
        )
          loadedNetworks.current.add('all')
      })
      .catch(() => {
        if (!cancelled && !scopeInvalidated.current) setCatalogErrorKey(requestKey)
      })
      .finally(() => {
        if (!cancelled && !scopeInvalidated.current) setLoadingNetwork(null)
      })
    return () => {
      cancelled = true
    }
  }, [catalogEnabled, filter, retryRequest, scope.networks])
  const defaultTokens = useMemo(
    () =>
      tokens.filter(
        token =>
          token.isNative ||
          merged.defaultRoutes.has(swapAssetRoute(token)) ||
          normalSwapTokenKey(token) === selectedKey
      ),
    [merged.defaultRoutes, selectedKey, tokens]
  )
  return {
    tokens,
    defaultTokens,
    balances,
    portfolioPending,
    zcashPending: scope.zcashPending,
    pricesByTokenKey,
    loading: loadingNetwork === filter.network,
    error: catalogErrorKey === `${filter.network}:${filter.search}`,
    retry: () => setRetryRequest(current => current + 1),
    onFilterChange: (next: { readonly search: string; readonly network: string }) => {
      if (scopeInvalidated.current) return
      setFilter(current =>
        current.search === next.search && current.network === next.network ? current : next
      )
    },
    addDiscoveredToken: (result: InspectedTokenAddress, choose: (token: RheaSwapToken) => void) => {
      if (scopeInvalidated.current) return 'Account changed'
      const matched =
        findVerifiedRheaSwapToken(result.candidate, merged.tokens) ??
        toWalletEvmSwapToken(result.candidate)
      if (!matched) return 'Select an available EVM network'
      if (!scopeInvalidated.current) choose(matched)
      return undefined
    }
  }
}

function swapDisplayedBalance(
  token: RheaSwapToken,
  catalog: {
    readonly balances?: ReadonlyMap<string, string>
    readonly portfolioPending: boolean
    readonly zcashPending: boolean
  }
): string | undefined {
  if (!catalog.balances) return undefined
  if (isZecToken(token)) {
    return catalog.zcashPending ? '—' : catalog.balances.get(swapTokenBalanceKey(token))
  }
  if (catalog.portfolioPending) return '—'
  return catalog.balances.get(swapTokenBalanceKey(token))
}

function swapAssetRoute(token: RheaSwapToken): string {
  return `${token.rheaChainId}:${token.isNative ? 'native' : token.rheaAddress.toLowerCase()}:${token.decimals}`
}
