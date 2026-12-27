import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { MultichainActivityPanel } from '@/popup/components/transaction/MultichainActivityPanel'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'
import type { ReadyAssetDetailScope } from '../hooks/use-scope'

export function ActivitySection({
  scope,
  balances,
  onItemClick
}: {
  readonly scope: ReadyAssetDetailScope
  readonly balances: Pick<
    AssetDetailBalances,
    'historyUrl' | 'splitPublicZcashDetail' | 'zcashFundingLabels' | 'activityFilterDomain'
  >
  readonly onItemClick: AssetDetailActions['handleActivityClick']
}) {
  const { t } = useTranslation()
  const { historyUrl, splitPublicZcashDetail, activityFilterDomain, zcashFundingLabels } = balances
  const transparentLabel = zcashFundingLabels.transparent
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
          walletId={scope.effectiveWalletId}
          accountId={scope.effectiveAccountId}
          network={scope.currentNetwork}
          portfolio={scope.model}
          accountNetworks={scope.storageV2Account?.networks}
          filterAssetId={scope.asset.asset.id}
          filterDomain={activityFilterDomain}
          showStatusFilter={activityFilterDomain === 'shield'}
          accountMode="main"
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
