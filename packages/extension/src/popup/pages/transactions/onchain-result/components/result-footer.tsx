import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import type { TransactionId } from '@/core/transactions/domain'

export function ResultFooter({
  resultAction,
  explorerUrl,
  transactionId,
  onDone,
  onViewActivity
}: {
  readonly resultAction: 'retry' | 'done' | 'explorer' | 'activity'
  readonly explorerUrl: string
  readonly transactionId: TransactionId
  readonly onDone: () => void
  readonly onViewActivity: (transactionId: TransactionId) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex w-full flex-col gap-2">
      {resultAction === 'explorer' && explorerUrl ? (
        <Button asChild className="h-[45px] w-full">
          <a href={explorerUrl} target="_blank" rel="noopener noreferrer">
            {t('send.viewExplorer')}
          </a>
        </Button>
      ) : resultAction === 'activity' ? (
        <Button className="h-[45px] w-full" onClick={() => onViewActivity(transactionId)}>
          {t('send.viewActivity')}
        </Button>
      ) : null}
      <Button
        variant={resultAction === 'done' ? 'default' : 'outline'}
        className="h-[45px] w-full"
        onClick={onDone}
      >
        {t('send.done')}
      </Button>
    </div>
  )
}
