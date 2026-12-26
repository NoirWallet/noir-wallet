import { useTranslation } from '@/i18n'
import { ApprovalWindowLayout } from '@/popup/components/dapp/ApprovalWindowLayout'
import { Button } from '@/popup/components/ui/button'
import type { DAppApprovalRequest } from '@/popup/services/dapp-approval-request'
import type { DAppSite } from '@/popup/services/dapp-site'
import type { ReactNode } from 'react'
import { approvalRejectLabel } from '../utils/labels'
import { ViewingKeyShareConfirmation } from './viewing-key-share'

export function ApprovalFooter({
  action,
  isMultichainConnect,
  isLoading,
  retryFee,
  confirmLabel,
  confirmDisabled,
  viewingKeyReview,
  site,
  onReject,
  onConfirm,
  onRetryFee,
  onShareViewingKey,
  children
}: {
  readonly action: string
  readonly isMultichainConnect: boolean
  readonly isLoading: boolean
  readonly retryFee: boolean
  readonly confirmLabel: string
  readonly confirmDisabled: boolean
  readonly viewingKeyReview: Extract<DAppApprovalRequest, { action: 'exportViewingKey' }> | null
  readonly site: DAppSite
  readonly onReject: () => void
  readonly onConfirm: () => void
  readonly onRetryFee: () => void
  readonly onShareViewingKey: () => void
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={onReject}
            disabled={isLoading}
            size="lg"
          >
            {approvalRejectLabel(t, action, isMultichainConnect)}
          </Button>
          {viewingKeyReview ? (
            <ViewingKeyShareConfirmation
              key={viewingKeyReview.id}
              site={site}
              isLoading={isLoading}
              onConfirm={onShareViewingKey}
            />
          ) : (
            <Button
              className="flex-1 bg-primary hover:bg-primary/90"
              onClick={retryFee ? onRetryFee : onConfirm}
              isLoading={isLoading}
              disabled={confirmDisabled}
              size="lg"
            >
              {retryFee ? t('common.retry') : confirmLabel}
            </Button>
          )}
        </div>
      }
    >
      {children}
    </ApprovalWindowLayout>
  )
}
