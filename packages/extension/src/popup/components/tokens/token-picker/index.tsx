import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { formatChainName, formatShieldSymbol } from '@/lib/format'
import { ChainIcon } from '../../common/ChainIcon'
import { ChainSelector } from '../../common/ChainSelector'
import { ListSkeleton } from '../../ui/skeleton'
import { SearchInput } from '../../ui/input'
import { Button } from '../../ui/button'
import { ZcashFundingBadge } from '../../zcash/ZcashFundingBadge'
import {
  isExtraTokenPickerAsset,
  sortTokenPickerRows,
  type TokenPickerBalance,
  type TokenPickerPolicy
} from '@/popup/services/token-selector-visibility'
import { TokenIcon } from '../TokenIcon'
import { TokenBalanceDisplay } from '../TokenBalanceDisplay'
import { sortTokenSelectorNetworks } from '@/popup/services/token-selector-chain-order'
import { useTokenSelectorWindow } from '@/popup/hooks/useTokenSelectorWindow'
import {
  useTokenPickerDiscovery,
  type TokenPickerDiscovery
} from '@/popup/hooks/useTokenPickerDiscovery'
import type { TokenSearchFields } from '@/popup/pages/swap/model/token-selection'
import {
  comingSoonTokenPickerNetworks,
  composeTokenPickerNetworks,
  discoveryChainIdForNetwork,
  listTokenPickerRows,
  tokenPickerAssetAdapter,
  tokenPickerAssetBalance,
  type TokenPickerAsset
} from './token-picker-list'

export interface TokenSelectorNetwork {
  readonly id: string
  readonly label: string
  readonly iconChain: string
  readonly disabledReason?: string
}

export interface TokenSelectionItem {
  readonly key: string
  readonly symbol: string
  readonly symbolSuffix?: ReactNode
  readonly icon: ReactNode
  readonly subtitle?: string
  readonly balance?: ReactNode
  readonly balanceTitle?: string
  readonly ariaLabel?: string
  readonly title?: string
  readonly disabledReason?: string
  readonly busy?: boolean
}

export interface TokenPickerAdapter<Row> {
  readonly chainId: (row: Row) => string
  readonly matchesNetwork?: (row: Row, network: string) => boolean
  readonly searchFields: (row: Row) => TokenSearchFields
  readonly displayId?: (row: Row) => string | null
  readonly rowKey?: (row: Row) => string
}

export type { TokenPickerAsset }

export interface TokenPickerProps<Row> {
  readonly networks?: readonly TokenSelectorNetwork[]
  readonly unavailableNetworks?: readonly TokenSelectorNetwork[]
  readonly adapter?: TokenPickerAdapter<Row>
  readonly rows: readonly Row[]
  readonly defaultRows?: readonly Row[]
  readonly extraRows?: readonly Row[]
  readonly toItem?: (row: Row) => TokenSelectionItem
  readonly onSelect: (row: Row) => void
  readonly isDisabled?: (row: Row) => boolean
  readonly visibility?: { policy: TokenPickerPolicy; balance: (row: Row) => TokenPickerBalance }
  readonly emptyAction?: { label: string; onClick: () => void }
  readonly initialNetwork?: string
  readonly filter?: {
    readonly search: string
    readonly onSearchChange: (value: string) => void
    readonly selectedNetwork: string
    readonly onNetworkChange: (id: string) => void
    readonly queryKey?: string
  }
  readonly onFilterChange?: (filter: { readonly search: string; readonly network: string }) => void
  readonly selectedKey?: string
  readonly emptyMessage?: string
  readonly loading?: boolean
  readonly balancesHidden?: boolean
  readonly toolbar?: ReactNode
  readonly status?: ReactNode
  readonly afterRows?: ReactNode
  readonly discovery?: TokenPickerDiscovery
}

function networksFromAssets(assets: readonly TokenPickerAsset[]): TokenSelectorNetwork[] {
  const networks = new Map<string, TokenSelectorNetwork>()
  for (const asset of assets) {
    if (networks.has(asset.chainId)) continue
    networks.set(asset.chainId, {
      id: asset.chainId,
      label: asset.chainLabel ?? asset.chainName ?? formatChainName(asset.chainId),
      iconChain: asset.badgeBlockchain ?? asset.iconChain ?? asset.chainId
    })
  }
  return [...networks.values()]
}

function tokenPickerAssetItem(
  asset: TokenPickerAsset,
  balancesHidden: boolean
): TokenSelectionItem {
  const balance = tokenPickerAssetBalance(asset)
  const symbol = formatShieldSymbol(asset.symbol)
  const chainLabel = asset.chainLabel ?? asset.chainName ?? formatChainName(asset.chainId)
  return {
    key: asset.key,
    symbol,
    symbolSuffix: asset.zcashFundingSource ? (
      <ZcashFundingBadge source={asset.zcashFundingSource} />
    ) : asset.sourceLabel ? (
      <span className="min-w-0 truncate rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] text-muted">
        {asset.sourceLabel}
      </span>
    ) : undefined,
    icon: (
      <TokenIcon
        assetId={asset.assetId}
        symbol={symbol}
        icon={asset.iconUrl}
        blockchain={asset.badgeBlockchain ?? asset.iconChain ?? asset.chainId}
        nativeChain={asset.nativeIconChain}
        size={32}
      />
    ),
    subtitle: asset.subtitle ?? chainLabel,
    ariaLabel:
      asset.ariaLabel ??
      symbol +
        ' on ' +
        chainLabel +
        (balance === undefined ? '' : ', balance ' + balance + ' ' + symbol),
    title: asset.title,
    disabledReason: asset.disabledReason,
    balance:
      balance === undefined ? undefined : (
        <TokenBalanceDisplay
          amount={balance}
          symbol={symbol}
          priceUsd={asset.priceUsd == null ? undefined : String(asset.priceUsd)}
          balancesHidden={balancesHidden}
        />
      ),
    balanceTitle: balancesHidden || balance === '—' ? undefined : balance
  }
}

export function TokenPicker<Row>({
  adapter,
  rows,
  defaultRows,
  extraRows,
  toItem,
  networks: suppliedNetworks,
  unavailableNetworks,
  initialNetwork = 'all',
  filter,
  onFilterChange,
  isDisabled,
  visibility,
  emptyAction,
  selectedKey,
  onSelect,
  emptyMessage = 'No tokens found',
  loading = false,
  balancesHidden = false,
  toolbar,
  status,
  afterRows,
  discovery
}: TokenPickerProps<Row>) {
  const builtin = !toItem && !adapter
  const activeAdapter =
    adapter ?? (builtin ? (tokenPickerAssetAdapter as TokenPickerAdapter<Row>) : undefined)
  const renderItem =
    toItem ?? ((row: Row) => tokenPickerAssetItem(row as TokenPickerAsset, balancesHidden))
  const [localSearch, setSearch] = useState('')
  const [localNetwork, setNetwork] = useState(initialNetwork)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [showExtraAssets, setShowExtraAssets] = useState(false)
  const previousRows = useRef<{ filter: string; keys: readonly string[] } | null>(null)
  const policy = visibility?.policy
  const balance = visibility?.balance
  const baseNetworks =
    suppliedNetworks ?? (builtin ? networksFromAssets(rows as readonly TokenPickerAsset[]) : [])
  const networks =
    policy === 'withdrawal'
      ? []
      : composeTokenPickerNetworks(
          baseNetworks,
          unavailableNetworks,
          comingSoonTokenPickerNetworks(__ENABLED_CHAIN_FEATURE_FLAGS__)
        )
  const search = filter?.search ?? localSearch
  const onSearchChange = filter?.onSearchChange ?? setSearch
  const selectNetwork = filter?.onNetworkChange ?? setNetwork
  const requestedNetwork = filter?.selectedNetwork ?? localNetwork
  const effectiveNetwork =
    requestedNetwork === 'all' ||
    networks.some(network => network.id === requestedNetwork && !network.disabledReason)
      ? requestedNetwork
      : 'all'
  const deferredSearch = useDeferredValue(search)
  const deferredNetwork = useDeferredValue(effectiveNetwork)
  useEffect(() => {
    onFilterChange?.({ search: deferredSearch.trim(), network: effectiveNetwork })
  }, [deferredSearch, effectiveNetwork, onFilterChange])
  const filterKey = `${effectiveNetwork}:${deferredSearch.trim()}`
  const listed = useMemo(() => {
    const previous =
      !deferredSearch.trim() && previousRows.current?.filter === filterKey
        ? new Map(previousRows.current.keys.map((key, index) => [key, index]))
        : undefined
    const policyOrdered = policy && balance ? sortTokenPickerRows(rows, balance, policy) : undefined
    return listTokenPickerRows({
      rows: policyOrdered ?? rows,
      defaultRows,
      extraRows,
      network: deferredNetwork,
      search: deferredSearch,
      adapter: activeAdapter,
      balanceForRow: builtin
        ? row => {
            const amount = tokenPickerAssetBalance(row as TokenPickerAsset)
            return amount === undefined
              ? undefined
              : { amount, priceUsd: (row as TokenPickerAsset).priceUsd }
          }
        : undefined,
      previousOrder: previous,
      enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
      selectedKey,
      skipBalanceSort: Boolean(policy && balance)
    })
  }, [
    rows,
    defaultRows,
    extraRows,
    deferredNetwork,
    deferredSearch,
    activeAdapter,
    builtin,
    policy,
    balance,
    filterKey,
    selectedKey
  ])
  const matching = listed.rows
  useEffect(() => {
    previousRows.current = {
      filter: filterKey,
      keys: matching.map(row => activeAdapter?.rowKey?.(row) ?? '')
    }
  }, [activeAdapter, filterKey, matching])
  const grouped = policy === 'grouped'
  const extras = useMemo(
    () =>
      grouped && balance && !deferredSearch.trim()
        ? new Set(matching.filter(row => isExtraTokenPickerAsset(balance(row))))
        : null,
    [grouped, balance, deferredSearch, matching]
  )
  const hasExtraAssets = Boolean(extras?.size)
  const filtered = useMemo(
    () => (extras?.size && !showExtraAssets ? matching.filter(row => !extras.has(row)) : matching),
    [extras, matching, showExtraAssets]
  )
  const virtualWindow = useTokenSelectorWindow(
    `${filter?.queryKey ?? `${deferredNetwork}:${deferredSearch}`}:${showExtraAssets}`,
    filtered.length,
    (isDisabled ??
      (builtin ? (row: Row) => Boolean((row as TokenPickerAsset).disabledReason) : undefined))
      ? index =>
          (isDisabled ?? ((row: Row) => Boolean((row as TokenPickerAsset).disabledReason)))(
            filtered[index]!
          )
      : undefined
  )
  const entries = useMemo(
    () =>
      filtered.slice(virtualWindow.startIndex, virtualWindow.endIndex).map(row => ({
        row,
        item: renderItem(row)
      })),
    [filtered, renderItem, virtualWindow.startIndex, virtualWindow.endIndex]
  )
  const tokenDiscovery = useTokenPickerDiscovery(
    discovery
      ? {
          ...discovery,
          chainId:
            discovery.chainId !== undefined
              ? discovery.chainId
              : discoveryChainIdForNetwork(effectiveNetwork)
        }
      : undefined,
    search,
    filtered.length > 0
  )
  const orderedNetworks = sortTokenSelectorNetworks(networks, network => ({
    id: network.id,
    name: network.label
  }))
  const available = orderedNetworks.filter(network => !network.disabledReason)
  const primary = available.slice(0, 6)
  const more = available.slice(primary.length)
  const disabled = orderedNetworks.filter(network => network.disabledReason)
  const inspectedResult = tokenDiscovery.result
  const discoveredAddress = inspectedResult?.candidate.contractAddress
  const discoveredNetwork = available.find(network => network.id === effectiveNetwork)?.label
  const discoveredItem: TokenSelectionItem | null = inspectedResult
    ? {
        key: 'discovered:' + inspectedResult.candidate.assetId,
        symbol: inspectedResult.token.symbol,
        subtitle: `${discoveredNetwork ?? 'Selected network'} · ${discoveredAddress?.slice(0, 8)}...${discoveredAddress?.slice(-6)}`,
        title: discoveredAddress,
        ariaLabel: `${tokenDiscovery.adding ? 'Adding' : 'Add'} ${inspectedResult.token.symbol} on ${discoveredNetwork ?? 'selected network'} to wallet`,
        icon: <TokenIcon token={inspectedResult.token} size={32} />,
        symbolSuffix: (
          <span className="text-xs text-primary">{tokenDiscovery.adding ? 'Adding' : 'Add'}</span>
        ),
        disabledReason: tokenDiscovery.adding ? 'Adding token' : undefined,
        busy: tokenDiscovery.adding
      }
    : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChainSelector
        open={networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        selectedId={effectiveNetwork}
        onSelect={selectNetwork}
        options={[
          { id: 'all', name: 'All networks' },
          ...orderedNetworks.map(network => ({
            id: network.id,
            name: network.label,
            icon: network.iconChain,
            disabled: Boolean(network.disabledReason),
            note: network.disabledReason
          }))
        ]}
      />
      <div className="shrink-0 pb-2 pt-1.5">
        <SearchInput
          value={search}
          onChange={event => onSearchChange(event.target.value)}
          aria-label="Search tokens"
          placeholder="Search tokens"
          className="h-[45px] rounded-xl border-transparent bg-card"
          autoFocus
        />
        {toolbar}
        {networks.length > 0 && (
          <div
            className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1"
            role="group"
            aria-label="Filter assets by network"
          >
            <button
              type="button"
              onClick={() => selectNetwork('all')}
              aria-pressed={effectiveNetwork === 'all'}
              title="All networks"
              className={cn(
                'wallet-interactive flex size-9 shrink-0 items-center justify-center rounded-md border text-sm focus-visible:outline-2 focus-visible:outline-primary',
                effectiveNetwork === 'all'
                  ? 'border-primary text-foreground'
                  : 'border-transparent bg-card text-muted hover:text-foreground'
              )}
            >
              All
            </button>
            {primary.map(network => (
              <button
                key={network.id}
                type="button"
                onClick={() => selectNetwork(network.id)}
                aria-label={network.label}
                aria-pressed={effectiveNetwork === network.id}
                title={network.label}
                className={cn(
                  'wallet-interactive flex size-9 shrink-0 items-center justify-center rounded-md border hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary',
                  effectiveNetwork === network.id
                    ? 'border-primary bg-primary/10'
                    : 'border-transparent bg-card'
                )}
              >
                <ChainIcon
                  chain={network.iconChain}
                  width={28}
                  height={28}
                  className="rounded-[4px]"
                  showTooltip={false}
                  alt=""
                  aria-hidden="true"
                />
              </button>
            ))}
            {(more.length > 0 || disabled.length > 0) && (
              <button
                type="button"
                aria-label="More networks"
                title="More networks"
                onClick={() => setNetworkPickerOpen(true)}
                className={cn(
                  'wallet-interactive flex size-9 shrink-0 items-center justify-center rounded-md border bg-card focus-visible:outline-2 focus-visible:outline-primary',
                  more.some(network => network.id === effectiveNetwork)
                    ? 'border-primary bg-primary/10'
                    : 'border-transparent'
                )}
              >
                <Icon icon="lucide:ellipsis" width={17} height={17} />
              </button>
            )}
          </div>
        )}
        {status}
        {loading && search.trim().length > 0 && (
          <p role="status" className="mt-2 text-xs text-muted">
            Searching tokens...
          </p>
        )}
        {tokenDiscovery.inspecting && (
          <p role="status" className="mt-2 text-xs text-muted">
            Verifying token...
          </p>
        )}
        {tokenDiscovery.needsChain && (
          <p className="mt-2 text-xs text-muted">Select an EVM network to find this token</p>
        )}
        {tokenDiscovery.error && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {tokenDiscovery.error}
          </p>
        )}
      </div>
      <div
        ref={virtualWindow.scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        style={{ overflowAnchor: 'none' }}
        onScroll={virtualWindow.onScroll}
        onKeyDown={virtualWindow.onKeyDown}
      >
        {discoveredItem ? (
          <TokenPickerRow
            item={discoveredItem}
            selected={false}
            onSelect={() => void tokenDiscovery.addToken()}
          />
        ) : (loading || tokenDiscovery.inspecting) && filtered.length === 0 ? (
          <ListSkeleton rows={5} label="Loading tokens" className="px-1" />
        ) : filtered.length === 0 ? (
          <p
            className="py-8 text-center text-sm text-muted"
            role={tokenDiscovery.added ? 'status' : undefined}
          >
            {tokenDiscovery.added ?? emptyMessage}
          </p>
        ) : (
          <div>
            <div
              aria-hidden="true"
              style={{ height: virtualWindow.startIndex * virtualWindow.rowHeight }}
            />
            {entries.map(({ row, item }, index) => (
              <TokenPickerRow
                key={item.key}
                item={item}
                selected={(listed.selectedKey ?? selectedKey) === item.key}
                onSelect={() => {
                  const asset = row as TokenPickerAsset
                  if (builtin && asset.onSelect) asset.onSelect()
                  else onSelect(row)
                }}
                position={{
                  index: virtualWindow.startIndex + index,
                  total: virtualWindow.total,
                  rowHeight: virtualWindow.rowHeight
                }}
              />
            ))}
            <div
              aria-hidden="true"
              style={{
                height: (virtualWindow.total - virtualWindow.endIndex) * virtualWindow.rowHeight
              }}
            />
          </div>
        )}
        {afterRows}
        {emptyAction && !loading && rows.length === 0 && !search.trim() && (
          <div className="px-3 py-3">
            <Button size="wallet" className="w-full" onClick={emptyAction.onClick}>
              {emptyAction.label}
            </Button>
          </div>
        )}
        {hasExtraAssets && (
          <button
            type="button"
            className="wallet-interactive w-full rounded-lg px-3 py-3 text-sm font-medium text-primary hover:bg-white/5"
            aria-expanded={showExtraAssets}
            onClick={() => setShowExtraAssets(value => !value)}
          >
            {showExtraAssets ? 'Show fewer assets' : 'Show more assets'}
          </button>
        )}
      </div>
    </div>
  )
}

function TokenPickerRow({
  item,
  selected,
  onSelect,
  position
}: {
  readonly item: TokenSelectionItem
  readonly selected: boolean
  readonly onSelect: () => void
  readonly position?: Readonly<{ index: number; total: number; rowHeight: number }>
}) {
  return (
    <button
      data-token-index={position?.index}
      aria-posinset={position ? position.index + 1 : undefined}
      aria-setsize={position?.total}
      type="button"
      disabled={Boolean(item.disabledReason)}
      aria-busy={item.busy || undefined}
      title={item.disabledReason ?? item.title}
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={item.ariaLabel}
      className={cn(
        'wallet-interactive flex min-h-[55px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-card active:bg-white/10 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed',
        position && 'overflow-hidden py-2',
        item.disabledReason && !item.busy && 'opacity-45',
        selected && 'bg-primary/[0.08]'
      )}
      style={position ? { height: position.rowHeight } : undefined}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {item.icon}
        <div className="min-w-0 flex-1">
          <span className={cn('flex min-w-0 items-center', item.symbolSuffix && 'gap-1.5')}>
            <span className="block truncate font-semibold">{item.symbol}</span>
            {item.symbolSuffix}
          </span>
          {item.subtitle && (
            <span className="block truncate text-xs text-muted">{item.subtitle}</span>
          )}
        </div>
      </div>
      {item.balance !== undefined && (
        <div
          className={cn('min-w-0 max-w-[55%] shrink-0 text-right', position && '[&_p]:truncate')}
          title={item.balanceTitle}
        >
          {item.balance}
        </div>
      )}
      {item.busy && (
        <Icon
          icon="lucide:loader-2"
          width={16}
          height={16}
          className="shrink-0 animate-spin text-primary"
          aria-hidden="true"
        />
      )}
      {selected && (
        <Icon
          icon="lucide:check"
          width={16}
          height={16}
          className="shrink-0 text-primary"
          aria-hidden="true"
        />
      )}
    </button>
  )
}
