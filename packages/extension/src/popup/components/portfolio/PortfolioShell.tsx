import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { Icon } from '@iconify/react'
import { formatFiatAmount } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import tokenViewIcon from '@/images/portfolio-token-view.svg'
import chainViewIcon from '@/images/portfolio-chain-view.svg'
import type { PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import type { AssetPriceReadModel } from '@/core/prices'
import type { Network } from '@/types'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { Tooltip } from '@/popup/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { NetworkFilter, NetworkFilterToolbar } from '@/popup/components/common/NetworkFilter'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import { useTranslation, type Translator } from '@/i18n'
import {
  PortfolioAssetGroupCard,
  PortfolioChainAssetRow,
  PortfolioAssetRowContent,
  portfolioAssetRowClassName
} from './PortfolioAssetGroupCard'
import { NearConfidentialHoldingRow } from './NearConfidentialHoldingRow'
import {
  buildPortfolioDisplay,
  getPortfolioChainBalanceStatus,
  getPortfolioChainSection,
  type PortfolioAssetGroup,
  type PortfolioTokenRow
} from '@/services/portfolio/portfolio-presentation'

type PortfolioViewMode = 'assets' | 'chains'

interface PortfolioShellProps {
  readonly listHeader?: ReactNode
  readonly domain: AssetDomain
  readonly model: PortfolioReadModel
  readonly sourceModel: PortfolioReadModel
  readonly network: Network
  readonly prices: AssetPriceReadModel | null
  readonly priceStatus?: 'loading' | 'ready' | 'error'
  readonly balancesHidden?: boolean
  readonly view: PortfolioViewMode
  readonly onViewChange: (view: PortfolioViewMode) => void
  readonly chainListExpanded: boolean
  readonly onChainListExpandedChange: (expanded: boolean) => void
  readonly refreshing: boolean
  readonly refreshDisabled: boolean
  readonly selectedChainIds: readonly string[]
  readonly onSelectedChainIdsChange: (chainIds: readonly string[]) => void
  readonly onSelectAsset?: ComponentProps<typeof PortfolioAssetGroupCard>['onSelectAsset']
  readonly onSelectConfidentialAsset?: (tokenId: string) => void
  readonly onRefresh?: () => void
  readonly onManageTokens?: () => void
  readonly onMoveZecToQuantumSafe?: () => void
  readonly onShieldForAsset?: (
    assetId: string
  ) => ((trigger: HTMLButtonElement) => void) | undefined
}

function StatePanel({ icon, title }: { readonly icon: string; readonly title: string }) {
  return (
    <div className="flex min-h-40 flex-1 flex-col items-center justify-center px-6 py-8 text-center">
      <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-foreground/5">
        <Icon icon={icon} width={24} height={24} className="text-muted" />
      </div>
      <p className="text-sm font-medium text-muted">{title}</p>
    </div>
  )
}

function LoadingPanel({ t }: { readonly t: Translator }) {
  return (
    <div role="status" aria-label={t('portfolio.loadingPortfolio')} className="space-y-2 px-4 py-3">
      {[0, 1, 2].map(index => (
        <div
          key={index}
          className="flex min-h-[68px] animate-pulse items-center gap-3 rounded-xl bg-card px-3 py-2.5"
        >
          <div className="size-9 shrink-0 rounded-full bg-foreground/10" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-20 rounded bg-foreground/10" />
            <div className="h-2.5 w-24 rounded bg-foreground/5" />
          </div>
          <div className="h-3 w-16 rounded bg-foreground/10" />
        </div>
      ))}
      <span className="sr-only">{t('portfolio.loadingPortfolioBalances')}</span>
    </div>
  )
}

function BalanceReadError({
  chain,
  t,
  onRetry,
  disabled
}: {
  readonly chain: PortfolioChainView
  readonly t: Translator
  readonly onRetry?: () => void
  readonly disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span role="status" className="text-muted">
        {t('portfolio.balanceUnavailable')}
      </span>
      {onRetry && (
        <button
          type="button"
          aria-label={t('portfolio.retryNamedBalance', { name: chain.chain.displayName })}
          disabled={disabled}
          onClick={onRetry}
          className="wallet-interactive shrink-0 rounded px-1 py-1 text-primary disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary"
        >
          {t('common.retry')}
        </button>
      )}
    </div>
  )
}

function UnavailableChainBalance({
  chain,
  t,
  balancesHidden = false,
  onRetry,
  disabled
}: {
  readonly chain: PortfolioChainView
  readonly t: Translator
  readonly balancesHidden?: boolean
  readonly onRetry?: () => void
  readonly disabled?: boolean
}) {
  if (chain.chain.family === 'zcash') {
    return (
      <div
        role="status"
        aria-label={t('portfolio.namedBalanceUnavailable', { name: 'ZEC' })}
        className={portfolioAssetRowClassName}
      >
        <PortfolioAssetRowContent
          icon={
            <TokenIcon
              symbol="ZEC"
              nativeChain="zcash"
              blockchain="zcash"
              size={36}
              className="shrink-0"
            />
          }
          title={<p className="truncate text-base font-medium">ZEC</p>}
          subtitle={<BalanceReadError chain={chain} t={t} onRetry={onRetry} disabled={disabled} />}
          balance={
            balancesHidden ? (
              <>
                <p className="text-base font-medium">••••</p>
                <p className="mt-0.5 text-xs text-muted">••••</p>
              </>
            ) : (
              <span className="text-xs text-muted">{t('portfolio.unavailable')}</span>
            )
          }
        />
      </div>
    )
  }
  return (
    <div
      role="status"
      aria-label={t('portfolio.namedBalanceUnavailable', { name: chain.chain.displayName })}
      className="flex min-h-16 items-center gap-3 rounded-xl bg-card/60 px-3 py-3"
    >
      <ChainIcon
        chain={resolveChainIconAlias(chain.chain.family, chain.chain.displayName, chain.chain.id)}
        width={32}
        height={32}
        showTooltip={false}
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{chain.chain.displayName}</p>
        <BalanceReadError chain={chain} t={t} onRetry={onRetry} disabled={disabled} />
      </div>
      <span className="text-xs text-muted">{t('portfolio.unavailable')}</span>
    </div>
  )
}

function PortfolioViewIcon({
  view,
  active
}: {
  readonly view: PortfolioViewMode
  readonly active: boolean
}) {
  const icon = view === 'assets' ? tokenViewIcon : chainViewIcon

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-5 items-center justify-center text-[var(--color-wallet-secondary)] opacity-50 transition-colors',
        active && 'text-foreground opacity-100'
      )}
    >
      <span
        className="block size-5 bg-current"
        style={{
          WebkitMask: `url(${icon}) center / 20px 20px no-repeat`,
          mask: `url(${icon}) center / 20px 20px no-repeat`
        }}
      />
    </span>
  )
}

export function PortfolioShell({
  listHeader,
  model,
  sourceModel,
  network,
  domain,
  prices: sourcePrices,
  priceStatus = 'ready',
  balancesHidden = false,
  view,
  onViewChange,
  chainListExpanded,
  onChainListExpandedChange,
  refreshing,
  refreshDisabled,
  selectedChainIds: requestedChainIds,
  onSelectedChainIdsChange,
  onSelectAsset,
  onSelectConfidentialAsset,
  onRefresh,
  onManageTokens,
  onShieldForAsset,
  onMoveZecToQuantumSafe
}: PortfolioShellProps) {
  const { t } = useTranslation()
  const {
    prices,
    confidentialZec,
    selectedChainIds,
    visibleConfidential,
    separateConfidential,
    primaryRows,
    lowValueRows,
    sortedChains,
    networkOptions,
    zcashPlaceholder,
    unavailableChains,
    hasPendingBalances
  } = useMemo(
    () =>
      buildPortfolioDisplay({
        model,
        sourceModel,
        network,
        domain,
        sourcePrices,
        selectedChainIds: requestedChainIds,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
      }),
    [domain, model, network, requestedChainIds, sourceModel, sourcePrices]
  )
  const selectAsset: NonNullable<PortfolioShellProps['onSelectAsset']> = (
    assetId,
    fundingSource
  ) => {
    if (confidentialZec?.displayAsset && assetId === confidentialZec.assetId) {
      const tokenId = confidentialZec.mergedHolding?.entry.asset.tokenId
      if (tokenId) onSelectConfidentialAsset?.(tokenId)
    } else {
      onSelectAsset?.(assetId, fundingSource)
    }
  }
  const [expandedChainIds, setExpandedChainIds] = useState<ReadonlySet<string>>(() => new Set())
  const swapCatalog = useSwapTokenCatalog() ?? undefined
  const [lowValueExpanded, setLowValueExpanded] = useState(false)

  const displayedChains = chainListExpanded ? sortedChains : sortedChains.slice(0, 3)
  const showContent = model.status === 'ready' || model.status === 'partial'
  const zcashUnavailable =
    zcashPlaceholder && getPortfolioChainBalanceStatus(zcashPlaceholder) === 'unavailable'
  const hasAssetRows =
    primaryRows.length > 0 ||
    lowValueRows.length > 0 ||
    visibleConfidential.length > 0 ||
    (view === 'assets' && !!zcashPlaceholder)
  // Balances arrive from cache before prices resolve; show price/fiat skeletons
  // instead of a bare em dash until the first price model lands.
  const pricesLoading = priceStatus === 'loading'

  const renderAssetGroup = (group: PortfolioAssetGroup, scope: string) => {
    const key = `${scope}:${group.key}`
    const unavailableZcash = group.entries.find(
      ({ asset, chain }) =>
        asset === confidentialZec?.displayAsset &&
        getPortfolioChainBalanceStatus(chain) === 'unavailable'
    )?.chain
    return (
      <div key={key}>
        <PortfolioAssetGroupCard
          domain={domain}
          group={group}
          prices={prices}
          confidentialZec={confidentialZec}
          balancesHidden={balancesHidden}
          expanded={false}
          pricesLoading={pricesLoading}
          onSelectAsset={selectAsset}
          onShield={onShieldForAsset?.(group.entries[0].asset.asset.id)}
          onMoveToQuantumSafe={
            group.entries[0].chain.chain.family === 'zcash' &&
            group.entries[0].asset.asset.kind === 'native'
              ? onMoveZecToQuantumSafe
              : undefined
          }
          directAsset
          swapCatalog={swapCatalog}
        />
        {unavailableZcash && (
          <div className="px-4 pb-2 pl-16">
            <BalanceReadError
              chain={unavailableZcash}
              t={t}
              onRetry={onRefresh}
              disabled={refreshDisabled}
            />
          </div>
        )}
      </div>
    )
  }

  const renderTokenRow = (row: PortfolioTokenRow, scope: string) => {
    if (row.kind === 'group') return renderAssetGroup(row.group, scope)
    const { entry, chain } = row.holding
    return (
      <NearConfidentialHoldingRow
        key={`${scope}:${entry.asset.tokenId}`}
        entry={entry}
        chain={chain?.chain}
        showMarketPrice
        balancesHidden={balancesHidden}
        pricesLoading={pricesLoading}
        onClick={() => onSelectConfidentialAsset?.(entry.asset.tokenId)}
      />
    )
  }

  return (
    <section
      aria-label={t(domain === 'shield' ? 'portfolio.shieldAssets' : 'portfolio.portfolio')}
      className="flex min-h-0 flex-1 flex-col"
    >
      <h2 className="sr-only">{t('portfolio.portfolio')}</h2>
      <NetworkFilterToolbar>
        <NetworkFilter
          ariaLabelPrefix={t('portfolio.filterNetworks')}
          showManageNetworks
          options={networkOptions}
          selectedIds={selectedChainIds}
          onSelectionChange={onSelectedChainIdsChange}
        />

        <div className="flex shrink-0 items-center gap-1">
          {refreshing && (
            <span
              role="status"
              aria-label={t('portfolio.portfolioDataSyncing')}
              className="sr-only"
            >
              {t('portfolio.portfolioSyncing')}
            </span>
          )}
          <div
            role="group"
            aria-label={t('portfolio.portfolioView')}
            className="flex h-8 items-center gap-0.5 rounded-lg bg-[var(--home-toolbar-surface,var(--color-wallet-surface))] p-1"
          >
            <Tooltip content={t('portfolio.viewByToken')} side="bottom">
              <button
                type="button"
                aria-label={t('portfolio.showTokenView')}
                aria-pressed={view === 'assets'}
                onClick={() => onViewChange('assets')}
                className="wallet-interactive flex size-6 items-center justify-center rounded-md hover:bg-wallet-selected active:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 aria-pressed:bg-wallet-selected"
              >
                <PortfolioViewIcon view="assets" active={view === 'assets'} />
              </button>
            </Tooltip>
            <Tooltip content={t('portfolio.viewByNetwork')} side="bottom">
              <button
                type="button"
                aria-label={t('portfolio.showChainView')}
                aria-pressed={view === 'chains'}
                onClick={() => onViewChange('chains')}
                className="wallet-interactive flex size-6 items-center justify-center rounded-md hover:bg-wallet-selected active:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 aria-pressed:bg-wallet-selected"
              >
                <PortfolioViewIcon view="chains" active={view === 'chains'} />
              </button>
            </Tooltip>
          </div>
          {(onRefresh || onManageTokens) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('portfolio.portfolioOptions')}
                  className="wallet-interactive flex h-8 w-6 items-center justify-center rounded-lg text-wallet-secondary hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                >
                  <Icon icon="lucide:ellipsis" width={16} height={16} className="rotate-90" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="bg-[var(--color-wallet-surface)]">
                {onManageTokens && (
                  <DropdownMenuItem onSelect={onManageTokens}>
                    {t('portfolio.manageTokens')}
                  </DropdownMenuItem>
                )}
                {onRefresh && (
                  <DropdownMenuItem disabled={refreshDisabled} onSelect={onRefresh}>
                    {t('portfolio.refreshList')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </NetworkFilterToolbar>

      <div className="min-h-0 flex-1 pb-4">
        {listHeader}
        {model.status === 'loading' && !hasAssetRows ? (
          <LoadingPanel t={t} />
        ) : model.status === 'empty' && !hasAssetRows ? (
          <StatePanel
            icon="lucide:layers"
            title={t(domain === 'all' ? 'portfolio.noNetworks' : 'portfolio.noAssets')}
          />
        ) : showContent && selectedChainIds.length === 0 ? (
          <StatePanel icon="lucide:network" title={t('portfolio.noNetworkSelected')} />
        ) : showContent &&
          view === 'assets' &&
          !hasAssetRows &&
          unavailableChains.length === 0 &&
          !hasPendingBalances ? (
          <StatePanel
            icon="lucide:wallet-cards"
            title={t(
              selectedChainIds.length === 1 ? 'portfolio.noNetworkAssets' : 'portfolio.noAssets'
            )}
          />
        ) : view === 'assets' ? (
          <div className="pb-2">
            {zcashUnavailable && (
              <UnavailableChainBalance
                chain={zcashPlaceholder}
                t={t}
                balancesHidden={balancesHidden}
                onRetry={onRefresh}
                disabled={refreshDisabled}
              />
            )}
            {zcashPlaceholder && !zcashUnavailable && (
              <button
                type="button"
                aria-label={t('portfolio.viewDetailsOnNetwork', {
                  symbol: 'ZEC',
                  network: zcashPlaceholder.chain.displayName
                })}
                className={cn(
                  portfolioAssetRowClassName,
                  'home-list-row wallet-interactive focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary'
                )}
                onClick={() => selectAsset(`${zcashPlaceholder.chain.id}/slip44:133`)}
              >
                <PortfolioAssetRowContent
                  icon={<TokenIcon symbol="ZEC" nativeChain="zcash" size={36} />}
                  title={<p className="truncate text-base font-medium">ZEC</p>}
                  subtitle={null}
                  balance={
                    <span className="text-xs text-muted" role="status">
                      {balancesHidden ? '••••' : t('portfolio.syncing')}
                    </span>
                  }
                />
              </button>
            )}
            {primaryRows.map(row => renderTokenRow(row, 'assets:all'))}
            {unavailableChains.map(chain => (
              <UnavailableChainBalance
                key={chain.chain.id}
                chain={chain}
                t={t}
                balancesHidden={balancesHidden}
                onRetry={onRefresh}
                disabled={refreshDisabled}
              />
            ))}
            {lowValueRows.length > 0 && (
              <section>
                <button
                  type="button"
                  aria-expanded={lowValueExpanded}
                  aria-label={t(
                    lowValueExpanded ? 'portfolio.collapseLowValue' : 'portfolio.expandLowValue'
                  )}
                  onClick={() => setLowValueExpanded(current => !current)}
                  className="home-list-row wallet-interactive flex min-h-11 w-full items-center gap-2 px-4 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                >
                  <Icon icon="lucide:archive" width={16} height={16} className="text-muted" />
                  <span className="min-w-0 flex-1 text-sm font-medium">
                    {t('portfolio.lowValue')}
                  </span>
                  <span className="text-xs text-muted">
                    {t(
                      lowValueRows.length === 1
                        ? 'portfolio.assetCountOne'
                        : 'portfolio.assetCount',
                      {
                        count: String(lowValueRows.length)
                      }
                    )}
                  </span>
                  <Icon
                    icon="lucide:chevron-down"
                    width={13}
                    height={13}
                    className={cn(
                      'text-muted transition-transform',
                      lowValueExpanded && 'rotate-180'
                    )}
                  />
                </button>
                {lowValueExpanded && (
                  <div className="space-y-2">
                    {lowValueRows.map(row => renderTokenRow(row, 'assets:low-value'))}
                  </div>
                )}
              </section>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border pb-2">
            {displayedChains.map(chain => {
              const expanded = expandedChainIds.has(chain.chain.id)
              const { balanceStatus, chainFiat, hasNativeBalance, rows } = getPortfolioChainSection(
                chain,
                prices,
                visibleConfidential,
                confidentialZec
              )
              return (
                <section
                  key={chain.chain.id}
                  className="overflow-hidden"
                  aria-label={t('portfolio.namedPortfolio', { name: chain.chain.displayName })}
                >
                  <button
                    type="button"
                    aria-label={t(
                      expanded
                        ? 'portfolio.collapseNetworkTokens'
                        : 'portfolio.expandNetworkTokens',
                      {
                        name: chain.chain.displayName
                      }
                    )}
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedChainIds(current => {
                        const next = new Set(current)
                        if (next.has(chain.chain.id)) next.delete(chain.chain.id)
                        else next.add(chain.chain.id)
                        return next
                      })
                    }
                    className="home-list-row wallet-interactive flex min-h-[66px] w-full items-center gap-3 px-4 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                  >
                    <ChainIcon
                      chain={resolveChainIconAlias(
                        chain.chain.family,
                        chain.chain.displayName,
                        chain.chain.id
                      )}
                      width={32}
                      height={32}
                      className="shrink-0 rounded-[6px]"
                      showTooltip={false}
                    />
                    <span className="min-w-0 flex-1 truncate text-base font-medium">
                      {chain.chain.displayName}
                    </span>
                    {!balancesHidden &&
                    chainFiat === null &&
                    pricesLoading &&
                    balanceStatus !== 'loading' ? (
                      <Skeleton className="h-3 w-14" />
                    ) : (
                      <span className="text-base font-medium">
                        {balancesHidden
                          ? '••••'
                          : chainFiat === null
                            ? balanceStatus === 'unavailable' || balanceStatus === 'loading'
                              ? '—'
                              : formatFiatAmount('0', { showSign: true })
                            : formatFiatAmount(chainFiat, { showSign: true })}
                      </span>
                    )}
                    <Icon
                      icon="lucide:chevron-down"
                      width={13}
                      height={13}
                      className={cn('text-muted transition-transform', expanded && 'rotate-180')}
                    />
                  </button>
                  {chain.chain.family === 'zcash' &&
                    !hasNativeBalance &&
                    balanceStatus === 'unavailable' && (
                      <div className="px-4 pb-2 pl-16">
                        <BalanceReadError
                          chain={chain}
                          t={t}
                          onRetry={onRefresh}
                          disabled={refreshDisabled}
                        />
                      </div>
                    )}
                  {expanded &&
                    chain.assets.length === 0 &&
                    chain.chain.family !== 'zcash' &&
                    balanceStatus === 'unavailable' && (
                      <UnavailableChainBalance
                        chain={chain}
                        t={t}
                        balancesHidden={balancesHidden}
                        onRetry={onRefresh}
                        disabled={refreshDisabled}
                      />
                    )}
                  {expanded && rows.length > 0 && (
                    <div
                      role="region"
                      aria-label={t('portfolio.networkTokenBalances', {
                        name: chain.chain.displayName
                      })}
                      className="divide-y divide-border/70 border-t border-border/70"
                    >
                      {rows.map(row =>
                        row.kind === 'asset' ? (
                          <PortfolioChainAssetRow
                            key={row.asset.asset.id}
                            entry={{ asset: row.asset, chain }}
                            domain={domain}
                            prices={prices}
                            confidentialZec={confidentialZec}
                            balancesHidden={balancesHidden}
                            pricesLoading={pricesLoading}
                            onSelectAsset={selectAsset}
                            onShield={onShieldForAsset?.(row.asset.asset.id)}
                            onMoveToQuantumSafe={
                              chain.chain.family === 'zcash' && row.asset.asset.kind === 'native'
                                ? onMoveZecToQuantumSafe
                                : undefined
                            }
                            swapCatalog={swapCatalog}
                          />
                        ) : (
                          <NearConfidentialHoldingRow
                            key={row.holding.entry.asset.tokenId}
                            entry={row.holding.entry}
                            chain={chain.chain}
                            showMarketPrice
                            balancesHidden={balancesHidden}
                            pricesLoading={pricesLoading}
                            onClick={() =>
                              onSelectConfidentialAsset?.(row.holding.entry.asset.tokenId)
                            }
                          />
                        )
                      )}
                    </div>
                  )}
                </section>
              )
            })}
            {separateConfidential
              .filter(item => !item.chain)
              .map(({ entry }) => (
                <NearConfidentialHoldingRow
                  key={entry.asset.tokenId}
                  entry={entry}
                  showMarketPrice
                  balancesHidden={balancesHidden}
                  pricesLoading={pricesLoading}
                  onClick={() => onSelectConfidentialAsset?.(entry.asset.tokenId)}
                />
              ))}
            {sortedChains.length > 3 && (
              <button
                type="button"
                aria-expanded={chainListExpanded}
                onClick={() => onChainListExpandedChange(!chainListExpanded)}
                className="home-list-row wallet-interactive flex min-h-11 w-full items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                {t(chainListExpanded ? 'portfolio.collapse' : 'portfolio.viewMore')}
                <Icon
                  icon={chainListExpanded ? 'lucide:chevron-up' : 'lucide:chevron-down'}
                  width={14}
                  height={14}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
