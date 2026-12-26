import { useTranslation } from '@/i18n'
import { formatTokenPrice } from '@/lib/number-format'
import { MarketPriceChart } from '@/popup/components/portfolio/MarketPriceChart'
import type { AssetMarketHistoryRange } from '@/core/prices'
import type { AssetMarketHistoryReadModel } from '@/core/prices'

export function MarketSection({
  points,
  range,
  historyStatus,
  priceStatus,
  priceUsd,
  formattedChange,
  changeDirection,
  priceAsOf,
  historyRanges,
  onRangeChange,
  onRetry
}: {
  readonly points: AssetMarketHistoryReadModel['points'] | null
  readonly range: AssetMarketHistoryRange
  readonly historyStatus: 'loading' | 'ready' | 'unsupported' | 'error'
  readonly priceStatus: 'loading' | 'error' | 'ready'
  readonly priceUsd: string | undefined
  readonly formattedChange: string | null
  readonly changeDirection: 'positive' | 'negative' | 'neutral'
  readonly priceAsOf: number | undefined
  readonly historyRanges: readonly AssetMarketHistoryRange[]
  readonly onRangeChange: (range: AssetMarketHistoryRange) => void
  readonly onRetry: () => void
}) {
  const { t } = useTranslation()
  return (
    <section className="py-4">
      <MarketPriceChart
        points={points}
        range={range}
        loading={historyStatus === 'loading'}
        priceLoading={priceStatus === 'loading'}
        priceLabel={priceUsd ? formatTokenPrice(priceUsd, { showSign: true }) : null}
        changeLabel={formattedChange}
        changeDirection={changeDirection}
        priceAsOf={priceAsOf}
        showRanges={historyStatus !== 'unsupported'}
        availableRanges={historyRanges}
        onRangeChange={onRangeChange}
        error={
          historyStatus === 'error' && !points?.length ? t('portfolio.chartUnavailable') : null
        }
        onRetry={onRetry}
      />
    </section>
  )
}
