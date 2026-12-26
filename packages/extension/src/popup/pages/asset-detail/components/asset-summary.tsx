import { formatBaseUnitAmount, formatFiatAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { BalanceSkeleton, Skeleton } from '@/popup/components/ui/skeleton'
import zcashChainIcon from '@/images/zcash-chain.svg'
import type { PortfolioAssetView } from '@/core/portfolio'

export function AssetSummary({
  asset,
  chainAlias,
  isZcashAsset,
  confidentialOnly,
  displayRaw,
  detailAmount,
  detailBalanceLoading,
  detailFiat,
  priceStatus
}: {
  readonly asset: PortfolioAssetView
  readonly chainAlias: string | null
  readonly isZcashAsset: boolean
  readonly confidentialOnly: boolean
  readonly displayRaw: string | null
  readonly detailAmount: string
  readonly detailBalanceLoading: boolean
  readonly detailFiat: string | null
  readonly priceStatus: 'loading' | 'error' | 'ready'
}) {
  return (
    <section className="flex flex-col items-center py-5 text-center">
      <div data-testid="asset-detail-token-icon">
        {isZcashAsset && !confidentialOnly ? (
          <div className="relative inline-block size-[52px]">
            <img src={zcashChainIcon} alt="ZEC" className="size-full rounded-full" />
            <img
              src={zcashChainIcon}
              alt="Zcash"
              className="absolute -bottom-0.5 -right-0.5 size-[45%] rounded-[20%] ring-1 ring-background"
            />
          </div>
        ) : (
          <TokenIcon
            assetId={asset.asset.id}
            symbol={formatSymbol(asset.metadata.symbol)}
            icon={asset.metadata.iconUrl}
            blockchain={chainAlias ?? undefined}
            size={52}
          />
        )}
      </div>
      <p
        className="mt-4 max-w-full break-all text-[26px] font-medium leading-tight"
        title={
          displayRaw === null
            ? undefined
            : `${formatBaseUnitAmount(displayRaw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`
        }
      >
        {detailBalanceLoading ? (
          <BalanceSkeleton className="h-6 w-24" />
        ) : (
          `${detailAmount} ${formatSymbol(asset.metadata.symbol)}`
        )}
      </p>
      {detailBalanceLoading || (priceStatus === 'loading' && detailFiat === null) ? (
        <Skeleton className="mt-2 h-4 w-20" />
      ) : (
        <p className="mt-1.5 text-sm text-muted">
          {detailFiat === null ? '—' : formatFiatAmount(detailFiat, { showSign: true })}
        </p>
      )}
    </section>
  )
}
