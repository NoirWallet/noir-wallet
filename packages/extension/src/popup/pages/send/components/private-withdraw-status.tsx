import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'

export function PrivateWithdrawStatus({
  loading,
  onBack
}: {
  loading?: boolean
  onBack?: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      <PageHeader title={t('portfolio.withdraw')} showBack onBack={onBack} />
      {loading ? (
        <ListSkeleton rows={1} label={t('portfolio.loadingAccount')} />
      ) : (
        <TransactionNotice message={t('swap.withdrawUnavailable')} />
      )}
    </>
  )
}
