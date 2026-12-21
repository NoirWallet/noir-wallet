import { useTranslation } from '@/i18n'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import { formatFiatAmount } from '@/lib/number-format'

export function AccountTotalValue({
  snapshot,
  hidden,
  className = 'mt-1 block text-xs font-normal leading-4 text-muted'
}: {
  readonly snapshot: Pick<AccountPortfolioValueSnapshot, 'totalUsd' | 'complete'> | null
  readonly hidden: boolean
  readonly className?: string
}) {
  const { t } = useTranslation()
  const value = hidden
    ? '••••'
    : snapshot
      ? formatFiatAmount(snapshot.totalUsd, { showSign: true })
      : '—'
  const accessibleValue = hidden
    ? t('account.totalHidden')
    : !snapshot
      ? t('account.totalUnavailable')
      : snapshot.complete
        ? t('account.total', { value })
        : t('account.estimatedTotal', { value })

  return (
    <span
      aria-label={accessibleValue}
      className={`tabular-nums ${className}`}
      title={!hidden && snapshot && !snapshot.complete ? t('account.partialTotal') : undefined}
    >
      {value}
    </span>
  )
}
