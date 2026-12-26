import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Profile } from './profile'
import { ActionRow } from './action-row'
import type { FallbackDetailScope } from '../utils/scope'

export function CatalogFallback({
  scope,
  onOpenAddresses
}: {
  readonly scope: FallbackDetailScope
  readonly onOpenAddresses: (walletId: string, accountId: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('account.detailsTitle')} showBack />
      {scope.account ? (
        <div className="page-content min-h-0 !px-0 !pt-4">
          <Profile walletId={scope.account.walletId} name={scope.account.name} />
          <ActionRow
            icon="lucide:layers-3"
            label={t('portfolio.address')}
            onClick={() => onOpenAddresses(scope.account!.walletId, scope.account!.accountId)}
          />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-5" role="status">
          <p className="text-center text-muted">
            {scope.loading ? t('common.loading') : t('portfolio.noAccount')}
          </p>
        </div>
      )}
    </div>
  )
}
