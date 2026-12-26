import { useTranslation } from '@/i18n'
import { ApprovalWindowLayout } from '@/popup/components/dapp/ApprovalWindowLayout'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'

export function LoadingState({
  isLoading,
  onReject
}: {
  readonly isLoading: boolean
  readonly onReject: () => void
}) {
  const { t } = useTranslation()
  return (
    <ApprovalWindowLayout
      footer={
        <Button
          variant="outline"
          className="w-full"
          onClick={onReject}
          isLoading={isLoading}
          disabled={isLoading}
          size="lg"
        >
          {t('dapp.reject')}
        </Button>
      }
    >
      <div role="status" aria-label={t('dapp.loadingApproval')} className="space-y-8 pt-6">
        <div className="flex flex-col items-center gap-4">
          <Skeleton className="size-16 rounded-2xl bg-foreground/[0.08]" />
          <div className="flex w-full flex-col items-center gap-2">
            <Skeleton className="h-5 w-40 bg-foreground/[0.08]" />
            <Skeleton className="h-3 w-52 bg-foreground/[0.05]" />
          </div>
        </div>
        <div className="space-y-3 rounded-xl border border-border/50 bg-card/50 p-4">
          <Skeleton className="h-3 w-28 bg-foreground/[0.08]" />
          <Skeleton className="h-3 w-full bg-foreground/[0.05]" />
          <Skeleton className="h-3 w-4/5 bg-foreground/[0.05]" />
        </div>
        <div className="space-y-3 rounded-xl border border-border/50 bg-muted/10 p-4">
          <Skeleton className="h-3 w-24 bg-foreground/[0.08]" />
          <Skeleton className="h-3 w-full bg-foreground/[0.05]" />
          <Skeleton className="h-3 w-3/4 bg-foreground/[0.05]" />
        </div>
      </div>
    </ApprovalWindowLayout>
  )
}
