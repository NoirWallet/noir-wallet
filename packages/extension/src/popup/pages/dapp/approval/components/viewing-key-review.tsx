import { useTranslation } from '@/i18n'
import {
  ApprovalContextCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { NETWORKS } from '@/config/networks'
import type { DAppApprovalRequest } from '@/popup/services/dapp-approval-request'
import type { DAppSite } from '@/popup/services/dapp-site'

export function ViewingKeyReview({
  site,
  viewingKeyReview
}: {
  readonly site: DAppSite
  readonly viewingKeyReview: Extract<DAppApprovalRequest, { action: 'exportViewingKey' }>
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <DAppRequestHeader {...site} action={t('dapp.viewingKey')} />
      <ApprovalContextCard
        rows={[
          { label: t('dapp.origin'), value: site.origin },
          { label: t('portfolio.account'), value: viewingKeyReview.data.accountName },
          { label: t('send.network'), value: NETWORKS[viewingKeyReview.network].name }
        ]}
      />
      <TransactionNotice message={t('dapp.viewingKeyNotice')} />
    </div>
  )
}
