import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'

interface ApprovalWindowLayoutProps {
  children: React.ReactNode
  footer: React.ReactNode
}

export function ApprovalWindowLayout({ children, footer }: ApprovalWindowLayoutProps) {
  return (
    <div className="page-container">
      <div
        data-testid="approval-scroll-region"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-6"
      >
        {children}
      </div>
      <footer
        data-testid="approval-footer"
        className="shrink-0 border-t border-border bg-background/95 p-5 shadow-lg backdrop-blur-md"
      >
        {footer}
      </footer>
    </div>
  )
}

interface ApprovalDecision {
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

export interface SiteApprovalProps extends ApprovalDecision {
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly favicon?: string
}

interface DecisionWindowProps extends ApprovalDecision {
  readonly children: React.ReactNode
  readonly ready: boolean
  readonly confirmLabel: string
  readonly rejectLabel?: string
}

export function DecisionWindow({
  children,
  ready,
  confirmLabel,
  rejectLabel,
  isLoading,
  onDecision
}: DecisionWindowProps) {
  const { t } = useTranslation()
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => onDecision(false)}
            disabled={isLoading}
            size="lg"
          >
            {rejectLabel ?? t('dapp.reject')}
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => onDecision(true)}
            isLoading={isLoading}
            disabled={isLoading || !ready}
            size="lg"
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      {children}
    </ApprovalWindowLayout>
  )
}
