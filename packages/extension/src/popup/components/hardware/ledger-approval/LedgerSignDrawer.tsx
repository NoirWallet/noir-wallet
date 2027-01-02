import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import type { LedgerDrawerStep } from '@/services/hardware/ledger-wallet-session'

export function LedgerSignDrawer({
  open,
  steps,
  error,
  onClose,
  onRetry,
  title,
  description,
  rejectDisabled
}: {
  readonly open: boolean
  readonly steps: readonly LedgerDrawerStep[]
  readonly error?: string | null
  readonly onClose: () => void
  readonly onRetry?: () => void
  readonly title?: string
  readonly description?: string
  readonly rejectDisabled?: boolean
}) {
  const { t } = useTranslation()
  const allConfirmed = steps.length > 0 && steps.every(step => step.status === 'confirmed')
  if (!open) return null
  return (
    <Dialog
      open
      onOpenChange={next => {
        if (!next && !rejectDisabled) onClose()
      }}
    >
      <DialogContent
        position="bottom"
        showCloseButton
        closeDisabled={rejectDisabled}
        overlayClassName="bg-transparent backdrop-blur-none"
        onPointerDownOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
      >
        <DialogTitle>{title ?? t('ledgerApproval.signWithLedger')}</DialogTitle>
        <div className="flex flex-col items-center gap-4 py-2">
          <Icon
            icon="lucide:loader-circle"
            width={64}
            height={64}
            className="animate-spin text-primary"
            aria-hidden="true"
          />
          <DialogDescription className="text-center text-lg font-semibold text-foreground">
            {description ?? t('ledgerApproval.confirmUsingHardware')}
          </DialogDescription>
        </div>
        {steps.length > 0 ? (
          <ol className="space-y-4">
            {steps.map((step, index) => (
              <li
                key={step.id}
                className="flex gap-3"
                aria-current={step.status === 'signing' ? 'step' : undefined}
              >
                <div className="relative flex w-6 shrink-0 justify-center">
                  {index < steps.length - 1 ? (
                    <span className="absolute bottom-[-16px] top-6 w-px bg-border" />
                  ) : null}
                  <span
                    className={cn(
                      'relative z-10 flex size-6 items-center justify-center rounded-full border bg-background',
                      step.status === 'confirmed'
                        ? 'border-primary text-primary'
                        : step.status === 'failed'
                          ? 'border-warning text-warning'
                          : step.status === 'signing'
                            ? 'border-transparent text-primary'
                            : 'border-muted text-muted'
                    )}
                  >
                    {step.status !== 'waiting' ? (
                      <Icon
                        icon={
                          step.status === 'confirmed'
                            ? 'lucide:check'
                            : step.status === 'failed'
                              ? 'lucide:triangle-alert'
                              : 'lucide:loader-circle'
                        }
                        width={step.status === 'signing' ? 24 : 14}
                        height={step.status === 'signing' ? 24 : 14}
                        className={step.status === 'signing' ? 'animate-spin' : undefined}
                        aria-hidden="true"
                      />
                    ) : null}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <p
                      className={cn(
                        'text-base font-medium',
                        step.status === 'waiting' && 'text-muted'
                      )}
                    >
                      {step.title}
                    </p>
                    <span
                      className={cn(
                        'shrink-0 text-xs font-medium',
                        step.status === 'confirmed'
                          ? 'text-primary'
                          : step.status === 'failed'
                            ? 'text-warning'
                            : step.status === 'signing'
                              ? 'text-foreground'
                              : 'text-muted'
                      )}
                    >
                      {stepStatusLabel(step.status, t)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{step.network}</p>
                  {step.status === 'confirmed' && step.hash ? (
                    <p className="mt-1 font-mono text-xs text-primary" title={step.hash}>
                      {formatSortAddress(step.hash)}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {error && onRetry ? (
          <Button variant="outline" size="wallet" className="w-full" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        ) : null}
        {allConfirmed ? null : (
          <Button
            variant="outline"
            size="wallet"
            className="w-full"
            disabled={rejectDisabled}
            onClick={onClose}
          >
            {t('ledgerApproval.reject')}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}

function stepStatusLabel(
  status: LedgerDrawerStep['status'],
  t: ReturnType<typeof useTranslation>['t']
): string {
  if (status === 'confirmed') return t('ledgerApproval.statusConfirmed')
  if (status === 'failed') return t('ledgerApproval.statusFailed')
  if (status === 'signing') return t('ledgerApproval.statusWaiting')
  return t('ledgerApproval.statusPending')
}
