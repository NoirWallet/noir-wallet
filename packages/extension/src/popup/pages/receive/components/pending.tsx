import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import type { ActivePublicReceiveScope } from '../utils/scope'

export function Pending({
  scope
}: {
  readonly scope: Exclude<ActivePublicReceiveScope, { kind: 'ready' }>
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('portfolio.address')} showBack />
      <div className="px-4 py-6 text-center text-sm text-muted">
        {scope.kind === 'error' ? (
          <TransactionNotice
            message={t('portfolio.receiveLoadAddressesFailed')}
            retryLabel={t('portfolio.tryAgain')}
            onRetry={() => void scope.refresh()}
          />
        ) : scope.kind === 'loading' ? (
          <ListSkeleton rows={4} label={t('portfolio.loadingAddresses')} card />
        ) : (
          <p role="status">{t('portfolio.noAccount')}</p>
        )}
      </div>
    </div>
  )
}
