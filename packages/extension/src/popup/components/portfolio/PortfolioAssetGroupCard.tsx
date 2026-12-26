import { Icon } from '@iconify/react'
import { useTranslation, type Translator } from '@/i18n'
import type { ReactNode } from 'react'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount, formatFiatAmount } from '@/lib/number-format'

import { cn } from '@/lib/utils'
import { formatSymbol } from '@/lib/format'
import type { PortfolioAssetView } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import type { SwapToken } from '@/services/swap/intents/intents-api'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import {
  lookupSwapTokenForWalletAsset,
  resolvePortfolioAssetIconUrl
} from '@/services/swap/portfolio-token-swap-icon'
import { BalanceHelp } from '@/popup/components/transaction/BalanceHelp'
import { getPortfolioAssetUsdValue } from '@/core/portfolio/portfolio-fiat'
import { formatDisplayAmount } from '@/services/portfolio/portfolio-format'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { PortfolioUnitPrice } from './PortfolioUnitPrice'
import {
  getMergedZecProviderBalances,
  getPortfolioAssetGroupUnitQuote,
  type PortfolioAssetGroup,
  type PortfolioAssetGroupEntry
} from '@/services/portfolio/portfolio-presentation'
import { publicZecRows, type AssetDomain } from '@/services/portfolio/asset-domains'
import type { FundingSource } from '@/types'
import {
  addNearConfidentialZecFiat,
  type NearConfidentialZecRow
} from '@/core/portfolio/near-confidential-holdings'
import {
  useZcashFundingLabels,
  ZcashFundingBadge
} from '@/popup/components/zcash/ZcashFundingBadge'
import { Tooltip } from '@/popup/components/ui/tooltip'

export const portfolioAssetRowClassName =
  'flex min-h-[72px] w-full min-w-0 items-center gap-[9px] px-4 py-2.5 text-left'

function PortfolioAssetActions({
  symbol,
  onShield,
  onMoveToQuantumSafe,
  children
}: {
  readonly symbol: string
  readonly onShield?: (trigger: HTMLButtonElement) => void
  readonly onMoveToQuantumSafe?: () => void
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  if (!onShield && !onMoveToQuantumSafe) return children
  return (
    <div
      className="portfolio-shield-row relative min-w-0"
      data-dual-actions={Boolean(onShield && onMoveToQuantumSafe) || undefined}
    >
      {children}
      <div className="portfolio-shield-action absolute top-1/2 right-4 z-10 flex -translate-y-1/2 gap-1.5">
        {onMoveToQuantumSafe && (
          <button
            type="button"
            aria-label={t('portfolio.moveToQuantumSafe')}
            onClick={onMoveToQuantumSafe}
            className="wallet-interactive flex rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
          >
            <ZcashFundingBadge
              source="bonsai"
              showIcon
              className="portfolio-quantum-action rounded-lg"
            />
          </button>
        )}
        {onShield && (
          <button
            type="button"
            aria-label={t('transaction.shieldAsset', { symbol: formatSymbol(symbol) })}
            aria-haspopup="dialog"
            onClick={event => onShield(event.currentTarget)}
            className="wallet-interactive flex h-7 items-center gap-1 rounded-lg border border-foreground/15 bg-background px-1.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          >
            <Icon icon="lucide:shield" width={14} className="text-primary" aria-hidden="true" />
            Shield
          </button>
        )}
      </div>
    </div>
  )
}

export function PortfolioAssetRowContent({
  icon,
  title,
  subtitle,
  balance
}: {
  readonly icon: ReactNode
  readonly title: ReactNode
  readonly subtitle: ReactNode
  readonly balance: ReactNode
}) {
  return (
    <>
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">{title}</div>
        {subtitle}
      </div>
      <div className="portfolio-row-balance min-w-0 max-w-[142px] shrink-0 text-right">
        {balance}
      </div>
    </>
  )
}

interface PortfolioAssetGroupCardProps {
  readonly domain?: AssetDomain
  readonly group: PortfolioAssetGroup
  readonly prices: AssetPriceReadModel | null
  readonly balancesHidden: boolean
  readonly confidentialZec?: NearConfidentialZecRow | null
  readonly expanded: boolean
  readonly pricesLoading?: boolean
  readonly directAsset?: boolean
  readonly onToggle?: () => void
  readonly onSelectAsset?: (assetId: string, fundingSource?: FundingSource) => void
  readonly onShield?: (trigger: HTMLButtonElement) => void
  readonly onMoveToQuantumSafe?: () => void
  readonly swapCatalog?: readonly SwapToken[]
}

interface PortfolioAssetBalanceRowProps {
  readonly domain?: AssetDomain
  readonly entry: PortfolioAssetGroupEntry
  readonly prices: AssetPriceReadModel | null
  readonly balancesHidden: boolean
  readonly confidentialZec?: NearConfidentialZecRow | null
  readonly leading: 'chain' | 'token'
  readonly fundingSource?: FundingSource
  readonly pricesLoading?: boolean
  readonly showUnitPrice?: boolean
  readonly onSelectAsset?: PortfolioAssetGroupCardProps['onSelectAsset']
  readonly onShield?: (trigger: HTMLButtonElement) => void
  readonly onMoveToQuantumSafe?: () => void
  readonly swapCatalog?: readonly SwapToken[]
}

function portfolioTokenIconProps(
  asset: PortfolioAssetView,
  catalog: readonly SwapToken[] | undefined,
  blockchain?: string
) {
  const assetId = asset.asset.id
  const swapToken = catalog ? lookupSwapTokenForWalletAsset(assetId, catalog) : null
  return {
    token: swapToken ?? undefined,
    assetId,
    symbol: formatSymbol(asset.metadata.symbol),
    icon: resolvePortfolioAssetIconUrl({
      assetId,
      metadataIconUrl: asset.metadata.iconUrl,
      catalog
    }),
    blockchain: blockchain ?? swapToken?.blockchain
  }
}

function assetAmount(asset: PortfolioAssetView): Big {
  return new Big(formatBaseUnitDecimalAmount(asset.balance.totalRaw, asset.metadata.decimals))
}

function assetPendingAmount(asset: PortfolioAssetView): Big {
  return new Big(formatBaseUnitDecimalAmount(asset.balance.pendingRaw, asset.metadata.decimals))
}

function PortfolioAssetQuantity({
  balancesHidden,
  amount,
  symbol,
  providerBalances
}: {
  readonly balancesHidden: boolean
  readonly amount: Big
  readonly symbol: string
  readonly providerBalances?: ReturnType<typeof getMergedZecProviderBalances>
}) {
  const quantity = (
    <p className="mt-0.5 break-all text-xs text-muted">
      {balancesHidden ? '••••' : `${formatDisplayAmount(amount)} ${formatSymbol(symbol)}`}
    </p>
  )
  if (balancesHidden || !providerBalances) return quantity
  return (
    <Tooltip
      side="top"
      className="max-w-[260px]"
      content={
        <div className="space-y-1.5">
          {providerBalances.map(({ provider, amount: providerAmount }) => (
            <div key={provider} className="flex items-start justify-between gap-4">
              <span className="shrink-0">{provider}</span>
              <span className="text-right tabular-nums">
                {formatDisplayAmount(new Big(providerAmount))} {formatSymbol(symbol)}
              </span>
            </div>
          ))}
        </div>
      }
    >
      {quantity}
    </Tooltip>
  )
}

function PendingAssetAmount({
  amount,
  symbol,
  t
}: {
  readonly amount: Big
  readonly symbol: string
  readonly t: Translator
}) {
  if (amount.lte(0)) return null
  return (
    <div className="flex min-w-0 items-center justify-end gap-1 px-3 pb-2.5 text-[11px] text-muted">
      <span className="min-w-0 break-all text-right">
        {t('portfolio.pendingAssetAmount', { amount: `${formatDisplayAmount(amount)} ${symbol}` })}
      </span>
      <BalanceHelp kind="pending" />
    </div>
  )
}

function PortfolioAssetBalanceRow({
  entry,
  domain,
  prices,
  balancesHidden,
  confidentialZec,
  leading,
  fundingSource,
  pricesLoading = false,
  showUnitPrice = true,
  onSelectAsset,
  onShield,
  onMoveToQuantumSafe,
  swapCatalog
}: PortfolioAssetBalanceRowProps) {
  const zcashFundingLabels = useZcashFundingLabels()
  const { t } = useTranslation()
  const amount = assetAmount(entry.asset)
  const pendingAmount = assetPendingAmount(entry.asset)
  const zec = confidentialZec?.assetId === entry.asset.asset.id ? confidentialZec : null
  const fiat = addNearConfidentialZecFiat(getPortfolioAssetUsdValue(entry.asset, prices), zec)
  const quote = findAssetPrice(prices, entry.asset.asset.id)
  const chainAlias = resolveChainIconAlias(
    entry.chain.chain.family,
    entry.chain.chain.displayName,
    entry.chain.chain.id
  )

  return (
    <div>
      <PortfolioAssetActions
        symbol={entry.asset.metadata.symbol}
        onShield={onShield}
        onMoveToQuantumSafe={onMoveToQuantumSafe}
      >
        <button
          type="button"
          aria-label={
            fundingSource
              ? t('portfolio.viewFundingDetailsOnNetwork', {
                  source: zcashFundingLabels[fundingSource],
                  symbol: formatSymbol(entry.asset.metadata.symbol),
                  network: entry.chain.chain.displayName
                })
              : t('portfolio.viewDetailsOnNetwork', {
                  symbol: formatSymbol(entry.asset.metadata.symbol),
                  network: entry.chain.chain.displayName
                })
          }
          onClick={() => onSelectAsset?.(entry.asset.asset.id, fundingSource)}
          className={cn(
            'home-list-row wallet-interactive flex min-h-[72px] w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left hover:bg-white/[0.05] active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
            !balancesHidden && pendingAmount.gt(0) && 'pb-0'
          )}
        >
          {leading === 'chain' ? (
            <ChainIcon
              chain={chainAlias}
              width={24}
              height={24}
              className="shrink-0 rounded-[6px]"
              showTooltip={false}
            />
          ) : (
            <TokenIcon
              {...portfolioTokenIconProps(entry.asset, swapCatalog, chainAlias)}
              size={32}
              className="shrink-0"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <p className="truncate text-base font-medium">
                {leading === 'chain'
                  ? entry.chain.chain.displayName
                  : formatSymbol(entry.asset.metadata.symbol)}
              </p>
              {domain === 'public' && entry.chain.chain.family === 'zcash' && (
                <ZcashFundingBadge source={fundingSource ?? 'transparent'} />
              )}
            </div>
            {showUnitPrice && (
              <PortfolioUnitPrice
                price={quote?.priceUsd ?? zec?.mergedHolding?.entry.priceUsd ?? null}
                percent24h={quote?.marketChange?.percent24h}
                changeFreshness={quote?.marketChange?.freshness}
                loading={pricesLoading}
              />
            )}
          </div>
          <div className="portfolio-row-balance max-w-[132px] shrink-0 text-right">
            {!balancesHidden && fiat === null && pricesLoading ? (
              <Skeleton className="ml-auto h-4 w-16" />
            ) : (
              <p className="break-all text-base font-medium">
                {balancesHidden
                  ? '••••'
                  : fiat === null
                    ? formatFiatAmount('0', { showSign: true })
                    : formatFiatAmount(fiat, { showSign: true })}
              </p>
            )}
            <PortfolioAssetQuantity
              balancesHidden={balancesHidden}
              amount={amount.plus(zec?.amount ?? '0')}
              symbol={entry.asset.metadata.symbol}
              providerBalances={getMergedZecProviderBalances([entry], zec, domain ?? 'all')}
            />
          </div>
        </button>
      </PortfolioAssetActions>
      {!balancesHidden && (
        <PendingAssetAmount
          amount={pendingAmount}
          symbol={formatSymbol(entry.asset.metadata.symbol)}
          t={t}
        />
      )}
    </div>
  )
}

export function PortfolioChainAssetRow({
  rows,
  ...props
}: Omit<PortfolioAssetBalanceRowProps, 'leading'> & { rows?: ReturnType<typeof publicZecRows> }) {
  rows ??= props.domain === 'public' ? publicZecRows(props.entry.asset) : undefined
  if (rows)
    return rows.map(({ source, asset }) => (
      <PortfolioAssetBalanceRow
        {...props}
        key={source}
        leading="token"
        entry={{ ...props.entry, asset }}
        fundingSource={source}
        onShield={source === 'transparent' ? props.onShield : undefined}
        onMoveToQuantumSafe={source === 'transparent' ? props.onMoveToQuantumSafe : undefined}
      />
    ))
  return <PortfolioAssetBalanceRow {...props} leading="token" />
}

export function PortfolioAssetGroupCard({
  group,
  domain = 'all',
  prices,
  balancesHidden,
  confidentialZec,
  expanded,
  pricesLoading = false,
  directAsset = false,
  onToggle,
  onSelectAsset,
  onShield,
  onMoveToQuantumSafe,
  swapCatalog
}: PortfolioAssetGroupCardProps) {
  const { t } = useTranslation()
  const rows =
    directAsset && domain === 'public' && group.entries[0] && publicZecRows(group.entries[0].asset)
  if (rows) {
    return (
      <PortfolioChainAssetRow
        rows={rows}
        entry={group.entries[0]}
        domain={domain}
        prices={prices}
        balancesHidden={balancesHidden}
        pricesLoading={pricesLoading}
        onSelectAsset={onSelectAsset}
        onShield={onShield}
        onMoveToQuantumSafe={onMoveToQuantumSafe}
        swapCatalog={swapCatalog}
      />
    )
  }
  const { amount, fiat } = group
  const pendingAmount = group.entries.reduce(
    (sum, entry) => sum.plus(assetPendingAmount(entry.asset)),
    new Big(0)
  )
  const zec = group.representativeAssetId === confidentialZec?.assetId ? confidentialZec : null
  const unitQuote = getPortfolioAssetGroupUnitQuote(group, prices)
  const representativeAsset = group.entries[0]?.asset
  const chainBadge =
    directAsset && group.entries[0]
      ? resolveChainIconAlias(
          group.entries[0].chain.chain.family,
          group.entries[0].chain.chain.displayName,
          group.entries[0].chain.chain.id
        )
      : undefined

  return (
    <article className="overflow-hidden">
      <PortfolioAssetActions
        symbol={group.symbol}
        onShield={onShield}
        onMoveToQuantumSafe={onMoveToQuantumSafe}
      >
        <button
          type="button"
          aria-label={
            directAsset
              ? t('portfolio.viewDetailsOnNetwork', {
                  symbol: formatSymbol(group.symbol),
                  network: String(group.entries[0]?.chain.chain.displayName)
                })
              : t(expanded ? 'portfolio.collapseTokenNetworks' : 'portfolio.expandTokenNetworks', {
                  name: formatSymbol(group.symbol)
                })
          }
          aria-expanded={directAsset ? undefined : expanded}
          onClick={() =>
            directAsset ? onSelectAsset?.(group.entries[0].asset.asset.id) : onToggle?.()
          }
          className={cn(
            portfolioAssetRowClassName,
            'home-list-row wallet-interactive focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
            !balancesHidden && pendingAmount.gt(0) && 'pb-0'
          )}
        >
          <PortfolioAssetRowContent
            icon={
              <TokenIcon
                {...(representativeAsset
                  ? portfolioTokenIconProps(representativeAsset, swapCatalog, chainBadge)
                  : {
                      assetId: group.representativeAssetId,
                      symbol: formatSymbol(group.symbol),
                      icon: group.iconUrl,
                      blockchain: chainBadge
                    })}
                size={32}
                className="shrink-0"
              />
            }
            title={
              <>
                <p className="truncate text-base font-medium">{formatSymbol(group.symbol)}</p>
                {domain === 'public' &&
                  group.entries.every(entry => entry.chain.chain.family === 'zcash') && (
                    <ZcashFundingBadge source="transparent" />
                  )}
                {!group.bundled && (
                  <span className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[9px] text-muted">
                    Custom
                  </span>
                )}
              </>
            }
            subtitle={
              <PortfolioUnitPrice
                price={unitQuote?.priceUsd ?? zec?.mergedHolding?.entry.priceUsd ?? null}
                percent24h={unitQuote?.percent24h}
                changeFreshness={unitQuote?.changeFreshness}
                loading={pricesLoading}
              />
            }
            balance={
              <>
                {!balancesHidden && fiat === null && pricesLoading ? (
                  <Skeleton className="ml-auto h-4 w-16" />
                ) : (
                  <p className="break-all text-base font-medium [[data-wallet-palette=public]_&]:font-semibold">
                    {balancesHidden
                      ? '••••'
                      : fiat === null
                        ? formatFiatAmount('0', { showSign: true })
                        : formatFiatAmount(fiat, { showSign: true })}
                  </p>
                )}
                <PortfolioAssetQuantity
                  balancesHidden={balancesHidden}
                  amount={amount}
                  symbol={group.symbol}
                  providerBalances={getMergedZecProviderBalances(group.entries, zec, domain)}
                />
              </>
            }
          />
          {!directAsset && (
            <Icon
              icon="lucide:chevron-down"
              width={15}
              height={15}
              className={cn('shrink-0 text-muted transition-transform', expanded && 'rotate-180')}
            />
          )}
        </button>
      </PortfolioAssetActions>
      {!balancesHidden && (
        <PendingAssetAmount amount={pendingAmount} symbol={formatSymbol(group.symbol)} t={t} />
      )}
      {!directAsset && expanded && (
        <div
          role="region"
          aria-label={t('portfolio.tokenNetworkBalances', { name: formatSymbol(group.symbol) })}
          className="divide-y divide-border/70 border-t border-border/70"
        >
          {group.entries.map(entry => (
            <PortfolioAssetBalanceRow
              key={entry.asset.asset.id}
              entry={entry}
              domain={domain}
              prices={prices}
              balancesHidden={balancesHidden}
              confidentialZec={confidentialZec}
              leading="chain"
              pricesLoading={pricesLoading}
              showUnitPrice={unitQuote === null}
              onSelectAsset={onSelectAsset}
            />
          ))}
        </div>
      )}
    </article>
  )
}
