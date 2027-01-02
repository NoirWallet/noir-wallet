import { useTranslation } from '@/i18n'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import type { PortfolioAssetView } from '@/core/portfolio'

export function PendingBalance({
  asset,
  pending
}: {
  readonly asset: PortfolioAssetView
  readonly pending: string
}) {
  const { t } = useTranslation()
  return (
    <section
      className="space-y-3 border-t border-border py-4"
      aria-label={t('portfolio.balanceBreakdown')}
    >
      <h2 className="text-sm font-semibold">{t('portfolio.balance')}</h2>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span className="text-muted">{t('portfolio.pending')}</span>
        <span
          className="min-w-0 break-all text-right text-sm"
          title={`${formatBaseUnitAmount(asset.balance.pendingRaw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`}
        >
          {pending} {formatSymbol(asset.metadata.symbol)}
        </span>
      </div>
    </section>
  )
}
