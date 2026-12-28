import { useTranslation } from '@/i18n'
import { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { FundingSource, Network } from '@/types'
import { resolveCatalogPriceAssetId } from '@/services/tokens/catalog-price-identity'
import { getZcashChainId } from '@/core/chains/registry'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import {
  type InspectedTokenAddress,
  type TokenAddressMatch
} from '@/services/tokens/token-address-discovery'
import { isEvmTokenContractAddress } from '@/core/tokens/evm-swap-token'
import { formatChainName, formatSortAddress, formatSymbol } from '@/lib/format'
import {
  mergeTokenSearchRows,
  rankTokenSearchFields,
  type TokenSearchFields
} from '@/core/tokens/search'
import { swapSearchChainIds } from '@/services/tokens/swap-search'
import { useSwapTokenSearch, type SwapSearchScope } from '@/popup/hooks/useSwapTokenSearch'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenBalanceDisplay } from '@/popup/components/tokens/TokenBalanceDisplay'
import {
  TokenPicker,
  type TokenSelectorNetwork,
  type TokenSelectionItem
} from '@/popup/components/tokens/TokenPicker'
import { sortTokenPickerRows } from '@/services/tokens/token-selector-visibility'
import { swapTokenBalanceKey } from '@/services/swap/swap-page-model'
import {
  createSwapPickerAdapter,
  deduplicateNativeEvmSwapDisplayRows,
  getNativeEvmSwapDisplayId,
  selectSwapCatalogCandidates
} from '@/services/swap/swap-token-selection'
import { createDebugRequestId, logDebugTiming } from '@/lib/logger'
import {
  deferredChainChoices,
  isSelectableSwapBlockchain
} from '@/services/account/chain-selection-availability'
import { useWalletStore } from '@/store/wallet-store'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'
import { getSwapWalletChainId } from '@/services/swap/swap-catalog-loading'

const defaultTokenKey = (token: SwapToken) => `${token.blockchain}:${token.assetId}`

export interface TokenSelectorExtraItem extends TokenSelectionItem {
  readonly blockchain: string
  readonly searchTerms: readonly string[]
  readonly selected?: boolean
  readonly onSelect: () => void
}

export interface SwapCatalogTokenPickerProps {
  searchScope?: SwapSearchScope
  selectedToken?: SwapToken
  onSelect: (token: SwapToken) => void
  tokenKey?: (token: SwapToken) => string
  tokens: readonly SwapToken[]
  defaultTokens?: readonly SwapToken[]
  balances?: ReadonlyMap<string, string>
  pricesByTokenKey?: ReadonlyMap<string, string>
  zcashFundingSource?: FundingSource
  catalogLoading?: boolean
  excludeAssetId?: string
  excludeToken?: (token: SwapToken) => boolean
  emptyMessage?: string
  unavailableNetworks?: readonly Readonly<{ id: string; label: string; iconChain: string }>[]
  availableNetworks?: readonly TokenSelectorNetwork[]
  onFilterChange?: (filter: { readonly search: string; readonly network: string }) => void
  onDiscoveredToken?: (result: InspectedTokenAddress) => string | void
  acceptsDiscoveredToken?: (match: TokenAddressMatch) => boolean
  extraItems?: readonly TokenSelectorExtraItem[]
  formatListSymbol?: (token: SwapToken) => string
  tokenSearchFields?: (token: SwapToken) => TokenSearchFields
  spotPriceNetwork?: Network
}

export function SwapCatalogTokenPicker({
  searchScope,
  selectedToken,
  onSelect,
  tokenKey = defaultTokenKey,
  tokens: providedTokens,
  defaultTokens,
  balances,
  pricesByTokenKey,
  zcashFundingSource,
  catalogLoading = false,
  excludeAssetId,
  excludeToken,
  emptyMessage,
  unavailableNetworks = [],
  availableNetworks,
  onFilterChange,
  onDiscoveredToken,
  acceptsDiscoveredToken,
  extraItems = [],
  formatListSymbol,
  tokenSearchFields,
  spotPriceNetwork
}: SwapCatalogTokenPickerProps) {
  const { t } = useTranslation()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [selectedBlockchain, setSelectedBlockchain] = useState('all')
  const onFilterChangeRef = useRef(onFilterChange)
  onFilterChangeRef.current = onFilterChange
  const [selectionTraceId] = useState(() => createDebugRequestId('token-selector'))
  const previousRows = useRef<{ filter: string; keys: readonly string[] } | null>(null)
  const tokens = useMemo(
    () =>
      providedTokens.filter(token =>
        isSelectableSwapBlockchain(token.blockchain, __ENABLED_CHAIN_FEATURE_FLAGS__)
      ),
    [providedTokens]
  )

  const networkOptions = useMemo(() => {
    if (availableNetworks) return []
    const options = new Map<string, string>()
    for (const token of tokens) {
      if (!options.has(token.blockchain)) {
        options.set(token.blockchain, formatChainName(token.blockchain))
      }
    }
    for (const item of extraItems) {
      if (!options.has(item.blockchain)) {
        options.set(item.blockchain, formatChainName(item.blockchain))
      }
    }
    return [...options].map(([id, label]) => ({ id, label }))
  }, [tokens, extraItems, availableNetworks])
  const configuredNetworks: readonly TokenSelectorNetwork[] =
    availableNetworks ?? networkOptions.map(option => ({ ...option, iconChain: option.id }))
  const effectiveBlockchain =
    selectedBlockchain === 'all' ||
    configuredNetworks.some(option => option.id === selectedBlockchain && !option.disabledReason)
      ? selectedBlockchain
      : 'all'
  const searchChains = searchScope
    ? swapSearchChainIds(
        configuredNetworks
          .filter(
            option =>
              !option.disabledReason &&
              (effectiveBlockchain === 'all' || option.id === effectiveBlockchain) &&
              isSelectableSwapBlockchain(option.id, __ENABLED_CHAIN_FEATURE_FLAGS__)
          )
          .map(option => option.id)
      )
    : []
  const directory = useSwapTokenSearch(searchScope, search, searchChains, onSelect)
  const isExcluded = (token: SwapToken) => excludeToken?.(token) ?? token.assetId === excludeAssetId
  const selectorNetworks = [
    ...configuredNetworks,
    ...unavailableNetworks
      .filter(option => !configuredNetworks.some(available => available.id === option.id))
      .map(option => ({ ...option, disabledReason: t('swap.unsupportedNetwork') })),
    ...deferredChainChoices(__ENABLED_CHAIN_FEATURE_FLAGS__).map(option => ({
      id: `coming-soon:${option.family}`,
      label: option.label,
      iconChain: option.iconAlias,
      disabledReason: t('common.comingSoon')
    }))
  ]
  useEffect(() => {
    onFilterChangeRef.current?.({ search: deferredSearch.trim(), network: effectiveBlockchain })
  }, [deferredSearch, effectiveBlockchain])
  const selectedTokenKey = selectedToken ? tokenKey(selectedToken) : undefined
  const filterKey = `${effectiveBlockchain}:${deferredSearch}`
  const filteredTokens = useMemo(() => {
    const startedAt = performance.now()
    const searching = Boolean(deferredSearch.trim())
    const defaults = !searching && defaultTokens
    const availableTokenKeys = defaults ? new Set(tokens.map(tokenKey)) : undefined
    const searchRanks = new Map<SwapToken, number>()
    const previous =
      !searching && previousRows.current?.filter === filterKey
        ? new Map(previousRows.current.keys.map((key, index) => [key, index]))
        : undefined
    const candidates = selectSwapCatalogCandidates({
      tokens,
      defaultTokens,
      blockchain: effectiveBlockchain,
      searching
    }).filter(token => {
      if (availableTokenKeys && !availableTokenKeys.has(tokenKey(token))) return false
      if (isExcluded(token)) return false
      if (effectiveBlockchain !== 'all' && token.blockchain !== effectiveBlockchain) return false
      if (!searching) return true
      const fields: TokenSearchFields = tokenSearchFields?.(token) ?? token
      const rank = rankTokenSearchFields(
        'isNative' in token && token.isNative
          ? {
              ...fields,
              searchTerms: [...(fields.searchTerms ?? []), formatChainName(token.blockchain)]
            }
          : fields,
        deferredSearch
      )
      searchRanks.set(token, rank)
      return rank < 99
    })
    const { balance, compareTies } = createSwapPickerAdapter({
      balances,
      tokenKey,
      priceForToken: (token, key) => pricesByTokenKey?.get(key) ?? token.price,
      previousOrder: previous,
      defaultOrder:
        !searching && defaultTokens
          ? new Map(defaultTokens.map((token, index) => [tokenKey(token), index]))
          : undefined
    })
    const ranked = sortTokenPickerRows(candidates, balance, 'all', compareTies)
    if (searching) ranked.sort((left, right) => searchRanks.get(left)! - searchRanks.get(right)!)
    logDebugTiming(
      selectionTraceId,
      `filter-sort input=${tokens.length} output=${ranked.length} queryLength=${deferredSearch.length}`,
      startedAt
    )
    return deduplicateNativeEvmSwapDisplayRows(ranked, tokenKey, selectedTokenKey)
  }, [
    tokens,
    defaultTokens,
    excludeAssetId,
    excludeToken,
    effectiveBlockchain,
    deferredSearch,
    balances,
    pricesByTokenKey,
    selectionTraceId,
    filterKey,
    tokenKey,
    selectedTokenKey,
    tokenSearchFields
  ])
  useEffect(() => {
    previousRows.current = {
      filter: filterKey,
      keys: filteredTokens.map(token => tokenKey(token))
    }
  }, [filterKey, filteredTokens, tokenKey])
  const visibleExtraItems = extraItems.filter(item => {
    if (effectiveBlockchain !== 'all' && item.blockchain !== effectiveBlockchain) return false
    return rankTokenSearchFields(item, deferredSearch) < 99
  })
  let rows: readonly (SwapToken | TokenSelectorExtraItem)[] = filteredTokens
  if (visibleExtraItems.length > 0) {
    rows = [...visibleExtraItems, ...filteredTokens]
    if (deferredSearch.trim()) {
      rows = rows
        .map(row => ({ row, rank: rankTokenSearchFields(row, deferredSearch) }))
        .sort((left, right) => left.rank - right.rank)
        .map(({ row }) => row)
    }
  }
  rows = mergeTokenSearchRows(
    rows,
    directory.tokens.filter(token => !isExcluded(token)),
    deferredSearch
  )
  const toItem = (row: SwapToken | TokenSelectorExtraItem): TokenSelectionItem => {
    if ('onSelect' in row) return row
    const token = row
    const balance = balances?.get(swapTokenBalanceKey(token))
    const symbol = formatListSymbol?.(token) ?? formatSymbol(token.symbol)
    const chainName = formatChainName(token.blockchain)
    const address = searchScope && search.trim() ? token.contractAddress : undefined
    return {
      key: tokenKey(token),
      busy: directory.checking === token,
      disabledReason: directory.checking === token ? t('common.loadingTokens') : undefined,
      title: address ? [token.name, address].filter(Boolean).join(' · ') : undefined,
      symbol,
      symbolSuffix:
        token.blockchain === 'zec' && zcashFundingSource ? (
          <ZcashFundingBadge source={zcashFundingSource} />
        ) : address && token.name && token.name !== symbol ? (
          <span className="truncate text-xs text-muted">{token.name}</span>
        ) : undefined,
      icon: <TokenIcon token={token} size={32} nativeReceipt={formatListSymbol !== undefined} />,
      subtitle: address ? `${chainName} · ${formatSortAddress(address)}` : chainName,
      ariaLabel:
        symbol +
        ' on ' +
        chainName +
        (address ? `, ${address}` : '') +
        (balance === undefined ? '' : ', balance ' + balance + ' ' + symbol),
      balance:
        balance === undefined ? undefined : (
          <TokenBalanceDisplay
            amount={balance}
            symbol={symbol}
            priceUsd={pricesByTokenKey?.get(tokenKey(token))}
          />
        )
    }
  }
  const address = search.trim().toLowerCase()
  const discoveryChains = isEvmTokenContractAddress(address)
    ? RHEA_SWAP_CHAIN_CATALOG.flatMap(chain => {
        if (
          chain.walletFamily !== 'evm' ||
          (effectiveBlockchain !== 'all' && chain.blockchain !== effectiveBlockchain) ||
          !configuredNetworks.some(
            option => option.id === chain.blockchain && !option.disabledReason
          )
        ) {
          return []
        }
        const chainId = getSwapWalletChainId(chain)
        return chainId ? [{ chainId, blockchain: chain.blockchain }] : []
      })
    : []
  const knownChainIds = discoveryChains
    .filter(chain =>
      filteredTokens.some(
        token =>
          token.blockchain === chain.blockchain && token.contractAddress?.toLowerCase() === address
      )
    )
    .map(chain => chain.chainId)
  const selectedDisplayId = selectedToken ? getNativeEvmSwapDisplayId(selectedToken) : null
  const selectedDisplayToken = selectedDisplayId
    ? filteredTokens.find(token => getNativeEvmSwapDisplayId(token) === selectedDisplayId)
    : undefined
  return (
    <TokenPicker
      networks={selectorNetworks}
      filter={{
        search,
        onSearchChange: setSearch,
        selectedNetwork: effectiveBlockchain,
        onNetworkChange: setSelectedBlockchain,
        queryKey: filterKey
      }}
      rows={rows}
      spotPrices={
        spotPriceNetwork && {
          network: spotPriceNetwork,
          assetId: row =>
            'onSelect' in row
              ? row.blockchain === 'zec'
                ? `${getZcashChainId(spotPriceNetwork)}/slip44:133`
                : undefined
              : directory.isRemote(row)
                ? undefined
                : resolveCatalogPriceAssetId(row, spotPriceNetwork, 'rhea')
        }
      }
      toItem={toItem}
      isDisabled={row =>
        directory.checking === row || ('onSelect' in row && Boolean(row.disabledReason))
      }
      selectedKey={
        visibleExtraItems.find(item => item.selected)?.key ??
        (selectedDisplayToken ? tokenKey(selectedDisplayToken) : selectedTokenKey)
      }
      onSelect={row => {
        if ('onSelect' in row) {
          directory.cancelVerification()
          row.onSelect()
        } else void directory.select(row)
      }}
      loading={rows.length === 0 && (catalogLoading || directory.pending)}
      emptyMessage={emptyMessage ?? t('common.noTokens')}
      discovery={
        onDiscoveredToken && currentWalletId && currentAccountId
          ? {
              scopeKey: `${currentNetwork}:${currentWalletId}:${currentAccountId}`,
              chainIds: discoveryChains.map(chain => chain.chainId),
              knownChainIds,
              accepts: acceptsDiscoveredToken,
              onAdded: onDiscoveredToken
            }
          : undefined
      }
    />
  )
}
