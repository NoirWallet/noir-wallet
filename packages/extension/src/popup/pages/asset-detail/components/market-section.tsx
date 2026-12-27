import { useTranslation } from '@/i18n'
import { formatTokenPrice } from '@/lib/number-format'
import { MarketPriceChart } from '@/popup/components/portfolio/MarketPriceChart'
import type { AssetDetailBalances } from '../hooks/use-balances'

export function MarketSection({
  marketHistory,
  quote,
  change,
  priceStatus
}: AssetDetailBalances['market']) {
  const { t } = useTranslation()
  const { history, status, range, availableRanges, setRange, retry } = marketHistory
  if (status === 'unsupported' && !quote) return null
  const points = history?.points ?? null
  return (
    <section className="py-4">
      <MarketPriceChart
        points={points}
        range={range}
        loading={status === 'loading'}
        priceLoading={priceStatus === 'loading'}
        priceLabel={quote?.priceUsd ? formatTokenPrice(quote.priceUsd, { showSign: true }) : null}
        changeLabel={change.formattedChange}
        changeDirection={change.direction}
        priceAsOf={quote?.freshness === 'stale' ? quote.sourceUpdatedAt : undefined}
        showRanges={status !== 'unsupported'}
        availableRanges={availableRanges}
        onRangeChange={setRange}
        error={status === 'error' && !points?.length ? t('portfolio.chartUnavailable') : null}
        onRetry={retry}
      />
    </section>
  )
}
