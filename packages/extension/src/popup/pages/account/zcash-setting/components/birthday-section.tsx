import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import { Button } from '@/popup/components/ui/button'
import { Skeleton } from '@/popup/components/ui/skeleton'

export function BirthdaySection({
  birthdayLoading,
  birthdayDate,
  birthdayHeight,
  isCurrentAccount,
  birthdayCopied,
  onCopyHeight,
  onResync
}: {
  readonly birthdayLoading: boolean
  readonly birthdayDate: Date | null
  readonly birthdayHeight: number | null
  readonly isCurrentAccount: boolean
  readonly birthdayCopied: boolean
  readonly onCopyHeight: () => void
  readonly onResync: () => void
}) {
  const { locale, t } = useTranslation()
  return (
    <section
      className="rounded-xl border border-border bg-card p-3"
      aria-labelledby="zcash-birthday-heading"
    >
      <h2 id="zcash-birthday-heading" className="mb-3 text-xs text-muted">
        {t('networks.syncStart')}
      </h2>
      <div className="flex min-h-10 items-center justify-between gap-3 text-sm">
        <span>{t('networks.birthdayDate')}</span>
        {birthdayLoading ? (
          <Skeleton className="h-4 w-24" />
        ) : (
          <span>
            {birthdayDate?.toLocaleDateString(locale, {
              dateStyle: 'medium',
              timeZone: 'UTC'
            }) ?? '—'}
          </span>
        )}
      </div>
      <div className="flex min-h-10 items-center justify-between gap-3 text-sm">
        <span>{t('networks.birthdayHeight')}</span>
        {birthdayLoading ? (
          <Skeleton className="h-4 w-20" />
        ) : birthdayHeight ? (
          <button
            type="button"
            aria-label={t('networks.copyBirthdayHeight')}
            className="wallet-interactive inline-flex min-h-8 items-center gap-2 rounded text-xs hover:text-primary"
            onClick={onCopyHeight}
          >
            <span className="font-mono">{birthdayHeight.toLocaleString(locale)}</span>
            <CopyFeedbackIcon
              copied={birthdayCopied}
              width={15}
              height={15}
              className="text-muted"
            />
          </button>
        ) : (
          <span className="text-muted">—</span>
        )}
      </div>
      {isCurrentAccount && (
        <Button
          type="button"
          variant="outline"
          className="mt-2 h-8 w-full gap-1.5 border-border bg-white/[0.03] text-xs text-muted"
          onClick={onResync}
        >
          <Icon icon="lucide:refresh-cw" width={14} height={14} />
          {t('account.resyncZcash')}
        </Button>
      )}
    </section>
  )
}
