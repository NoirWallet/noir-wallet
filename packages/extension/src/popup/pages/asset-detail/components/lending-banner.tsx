import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { Skeleton } from '@/popup/components/ui/skeleton'
import zecLendingArtwork from '@/images/zec-lending.webp'
import type { PortfolioAssetView } from '@/core/portfolio'

export function LendingBanner({
  url,
  apr,
  isZcashAsset,
  asset
}: {
  readonly url: string
  readonly apr: string | null | undefined
  readonly isZcashAsset: boolean
  readonly asset: PortfolioAssetView
}) {
  const { t } = useTranslation()
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="wallet-interactive mb-2 flex min-h-[74px] items-center justify-between gap-2 rounded-xl bg-wallet-surface px-3.5 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <div className="flex min-w-0 flex-col items-start gap-1">
        <div className="flex flex-wrap items-center gap-x-1 text-base">
          <span>{t('portfolio.lendingApr')}</span>
          {apr === undefined ? (
            <div role="status" aria-label={t('portfolio.loadingApr')}>
              <Skeleton className="h-3.5 w-12" />
            </div>
          ) : (
            <span className="font-semibold tabular-nums">{apr ?? '—'}</span>
          )}
        </div>
        <span className="inline-flex min-h-6 items-center gap-1 rounded-full bg-white/[0.06] px-2 text-xs text-wallet-secondary">
          {t('portfolio.earnNow')}
          <Icon aria-hidden="true" icon="lucide:chevron-right" width={12} height={12} />
        </span>
      </div>
      {isZcashAsset ? (
        <img
          src={zecLendingArtwork}
          alt=""
          width={64}
          height={48}
          className="translate-y-1 shrink-0"
        />
      ) : (
        <span aria-hidden="true" className="shrink-0">
          <TokenIcon
            assetId={asset.asset.id}
            symbol={formatSymbol(asset.metadata.symbol)}
            icon={asset.metadata.iconUrl}
            size={36}
          />
        </span>
      )}
    </a>
  )
}
