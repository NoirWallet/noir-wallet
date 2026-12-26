import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { MultichainActivityPanel } from '@/popup/components/transaction/MultichainActivityPanel'
import type { ActivityItem } from '@/core/activity'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { Network } from '@/types/wallet'
import type { AssetDomain } from '@/services/portfolio/asset-domains'

export function ActivitySection({
  walletId,
  accountId,
  network,
  portfolio,
  accountNetworks,
  filterAssetId,
  filterDomain,
  showStatusFilter,
  historyUrl,
  splitPublicZcashDetail,
  transparentLabel,
  onItemClick
}: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly network: Network
  readonly portfolio: PortfolioReadModel | null
  readonly accountNetworks: AccountNetworksView['networks'] | undefined
  readonly filterAssetId: string
  readonly filterDomain: Exclude<AssetDomain, 'all'> | undefined
  readonly showStatusFilter: boolean
  readonly historyUrl: string | null
  readonly splitPublicZcashDetail: boolean
  readonly transparentLabel: string
  readonly onItemClick: (item: ActivityItem) => void
}) {
  const { t } = useTranslation()
  const historyFooter = historyUrl ? (
    <div className="flex justify-center border-t border-border/60 px-5 py-4 text-xs">
      <a
        href={historyUrl}
        aria-label={
          splitPublicZcashDetail
            ? t('portfolio.moreFundingActivityOnExplorer', { source: transparentLabel })
            : t('portfolio.moreActivityOnExplorer')
        }
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
      >
        {splitPublicZcashDetail
          ? t('portfolio.moreFundingActivity', { source: transparentLabel })
          : t('portfolio.more')}
        <Icon icon="lucide:external-link" width={12} height={12} aria-hidden="true" />
      </a>
    </div>
  ) : null

  return (
    <section className="border-t border-border pt-4">
      <h2 className="text-sm font-semibold">{t('portfolio.recentActivity')}</h2>
      <div className="-mx-5 mt-2">
        <MultichainActivityPanel
          walletId={walletId}
          accountId={accountId}
          network={network}
          portfolio={portfolio}
          accountNetworks={accountNetworks}
          filterAssetId={filterAssetId}
          filterDomain={filterDomain}
          showStatusFilter={showStatusFilter}
          accountMode={'main'}
          showToolbar={false}
          pageSize={5}
          localPagination
          historyFooter={historyFooter}
          compact
          onItemClick={onItemClick}
        />
      </div>
    </section>
  )
}
