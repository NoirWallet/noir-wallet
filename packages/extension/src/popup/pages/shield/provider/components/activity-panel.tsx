import { useTranslation } from '@/i18n'
import type { ActivityItem } from '@/core/activity'
import { MultichainActivityPanel } from '@/popup/components/transaction/MultichainActivityPanel'
import type { ReadyShieldProviderScope } from '../hooks/use-scope'
import type { ShieldProviderDetailState } from '../hooks/use-detail'

export function ActivityPanel({
  scope,
  detail,
  onItemClick
}: {
  readonly scope: ReadyShieldProviderScope
  readonly detail: ShieldProviderDetailState
  readonly onItemClick: (item: ActivityItem) => void
}) {
  const { t } = useTranslation()
  if (!scope.account) {
    return <p className="px-4 py-8 text-center text-sm text-muted">{t('activity.empty')}</p>
  }
  return (
    <MultichainActivityPanel
      walletId={scope.account.walletId}
      accountId={scope.account.accountId}
      network={scope.currentNetwork}
      portfolio={detail.model}
      accountNetworks={scope.activeAccount.networks}
      filterDomain="shield"
      shieldProvider={scope.provider}
      showToolbar={false}
      showStatusFilter
      compact
      onItemClick={item => onItemClick(item)}
    />
  )
}
