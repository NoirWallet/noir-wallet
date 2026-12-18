import { useDeferredValue, useMemo, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { ChainIcon } from '../common/ChainIcon'
import { ChainSelector } from '../common/ChainSelector'
import { ListSkeleton } from '../ui/skeleton'
import { SearchInput } from '../ui/input'
import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'
import {
  isExtraTokenPickerAsset,
  sortTokenPickerRows,
  type TokenPickerBalance,
  type TokenPickerPolicy
} from '@/popup/services/token-selector-visibility'
import { TokenAddressResults } from './TokenAddressResults'
import { isEvmTokenContractAddress } from '@/popup/services/token-address-discovery'
import { sortTokenSelectorNetworks } from '@/popup/services/token-selector-chain-order'
import { useTokenSelectorWindow } from '@/popup/hooks/useTokenSelectorWindow'
import { usePickerSpotPrices, type PickerSpotPrices } from '@/popup/hooks/useAssetPrices'
import type { TokenPickerDiscovery } from '@/popup/hooks/useTokenPickerDiscovery'
import {
  filterTokenPickerRows,
  type TokenSearchFields
} from '@/popup/services/swap-token-selection'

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
}

interface TokenPickerProps<Row> {
  readonly networks: readonly TokenSelectorNetwork[]
  readonly adapter?: TokenPickerAdapter<Row>
  readonly rows: readonly Row[]
  readonly toItem: (row: Row) => TokenSelectionItem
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
  readonly selectedKey?: string
  readonly emptyMessage?: string
  readonly loading?: boolean
  readonly toolbar?: ReactNode
  readonly afterRows?: ReactNode
  readonly discovery?: TokenPickerDiscovery & {
    knownChainIds?: readonly string[]
  }
  readonly spotPrices?: PickerSpotPrices<Row>
}

export function TokenPicker<Row>({
  adapter,
  rows,
  toItem,
  networks: suppliedNetworks,
  initialNetwork = 'all',
  filter,
  isDisabled,
  visibility,
  emptyAction,
  selectedKey,
  onSelect,
  emptyMessage: customEmptyMessage,
  loading = false,
  toolbar,
  afterRows,
  discovery,
  spotPrices
}: TokenPickerProps<Row>) {
  const { t } = useTranslation()
  const emptyMessage = customEmptyMessage ?? t('common.noTokens')
  const [localSearch, setSearch] = useState('')
  const [localNetwork, setNetwork] = useState(initialNetwork)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [showExtraAssets, setShowExtraAssets] = useState(false)
  const policy = visibility?.policy
  const balance = visibility?.balance
  const networks = policy === 'withdrawal' ? [] : suppliedNetworks
  const orderedRows = useMemo(
    () => (policy && balance ? sortTokenPickerRows(rows, balance, policy) : rows),
    [rows, policy, balance]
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
  const matching = useMemo(
    () =>
      adapter
        ? filterTokenPickerRows(orderedRows, deferredNetwork, deferredSearch, adapter)
        : orderedRows,
    [orderedRows, deferredNetwork, deferredSearch, adapter]
  )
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
  usePickerSpotPrices(filtered, spotPrices)
  const virtualWindow = useTokenSelectorWindow(
    `${filter?.queryKey ?? `${deferredNetwork}:${deferredSearch}`}:${showExtraAssets}`,
    filtered.length,
    isDisabled ? index => isDisabled(filtered[index]!) : undefined
  )
  const entries = useMemo(
    () =>
      filtered.slice(virtualWindow.startIndex, virtualWindow.endIndex).map(row => ({
        row,
        item: toItem(row)
      })),
    [filtered, virtualWindow.startIndex, virtualWindow.endIndex, toItem]
  )
  const addressSearch =
    discovery && isEvmTokenContractAddress(search) && discovery.chainIds.length > 0
  const orderedNetworks = sortTokenSelectorNetworks(networks, network => ({
    id: network.id,
    name: network.label
  }))
  const available = orderedNetworks.filter(network => !network.disabledReason)
  const primary = available.slice(0, 6)
  const more = available.slice(primary.length)
  const disabled = orderedNetworks.filter(network => network.disabledReason)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChainSelector
        open={networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        selectedId={effectiveNetwork}
        onSelect={selectNetwork}
        options={[
          { id: 'all', name: t('common.allNetworks') },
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
          aria-label={t('common.searchTokens')}
          placeholder={t('common.searchTokens')}
          className="h-[45px] rounded-xl border-transparent bg-card"
          autoFocus
        />
        {toolbar}
        {networks.length > 0 && (
          <div
            className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1"
            role="group"
            aria-label={t('common.filterAssets')}
          >
            <button
              type="button"
              onClick={() => selectNetwork('all')}
              aria-pressed={effectiveNetwork === 'all'}
              title={t('common.allNetworks')}
              className={cn(
                'wallet-interactive flex size-9 shrink-0 items-center justify-center rounded-md border text-sm focus-visible:outline-2 focus-visible:outline-primary',
                effectiveNetwork === 'all'
                  ? 'border-primary text-foreground'
                  : 'border-transparent bg-card text-muted hover:text-foreground'
              )}
            >
              {t('common.all')}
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
                aria-label={t('common.moreNetworks')}
                title={t('common.moreNetworks')}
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
        {discovery?.rpcOnly && !addressSearch && isEvmTokenContractAddress(search) && (
          <p className="mt-2 text-xs text-muted">{t('common.selectEvm')}</p>
        )}
      </div>
      <div
        ref={virtualWindow.scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        style={{ overflowAnchor: 'none' }}
        onScroll={virtualWindow.onScroll}
        onKeyDown={virtualWindow.onKeyDown}
      >
        {addressSearch && discovery && (!discovery.rpcOnly || !filtered.length) && (
          <TokenAddressResults
            discovery={discovery}
            search={search}
            knownChainIds={discovery.knownChainIds ?? []}
            hasMatches={filtered.length > 0}
          />
        )}
        {addressSearch && !filtered.length ? null : loading && filtered.length === 0 ? (
          <ListSkeleton rows={5} label={t('common.loadingTokens')} className="px-1" />
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm text-muted">{emptyMessage}</p>
            {emptyAction && orderedRows.length === 0 && !search.trim() && (
              <Button type="button" variant="link" className="mt-1" onClick={emptyAction.onClick}>
                {emptyAction.label}
              </Button>
            )}
          </div>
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
                selected={selectedKey === item.key}
                onSelect={() => onSelect(row)}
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
        {hasExtraAssets && (
          <button
            type="button"
            className="wallet-interactive w-full rounded-lg px-3 py-3 text-sm font-medium text-primary hover:bg-white/5"
            aria-expanded={showExtraAssets}
            onClick={() => setShowExtraAssets(value => !value)}
          >
            {t(showExtraAssets ? 'common.fewerAssets' : 'common.moreAssets')}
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
