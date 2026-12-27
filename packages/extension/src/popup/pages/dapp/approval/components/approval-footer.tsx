import { ApprovalWindowLayout } from '@/popup/components/dapp/ApprovalWindowLayout'
import { Button } from '@/popup/components/ui/button'
import type { ReactNode } from 'react'

export function ApprovalFrame({
  isLoading,
  rejectLabel,
  confirmLabel,
  confirmDisabled,
  confirmation,
  onReject,
  onConfirm,
  children
}: {
  readonly isLoading: boolean
  readonly rejectLabel: string
  readonly confirmLabel: string
  readonly confirmDisabled: boolean
  readonly confirmation?: ReactNode
  readonly onReject: () => void
  readonly onConfirm: () => void
  readonly children: ReactNode
}) {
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
            {rejectLabel}
          </Button>
          {confirmation ?? (
            <Button
              className="flex-1 bg-primary hover:bg-primary/90"
              onClick={onConfirm}
              isLoading={isLoading}
              disabled={confirmDisabled}
              size="lg"
            >
              {confirmLabel}
            </Button>
          )}
        </div>
      }
    >
      {children}
    </ApprovalWindowLayout>
  )
}
