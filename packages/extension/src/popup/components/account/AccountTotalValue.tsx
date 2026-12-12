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
  const value = hidden
    ? '••••'
    : snapshot
      ? formatFiatAmount(snapshot.totalUsd, { showSign: true })
      : '—'
  const accessibleValue = hidden
    ? 'Account total hidden'
    : !snapshot
      ? 'Account total unavailable'
      : snapshot.complete
        ? `Account total ${value}`
        : `Account total approximately ${value}`

  return (
    <span
      aria-label={accessibleValue}
      className={`tabular-nums ${className}`}
      title={
        !hidden && snapshot && !snapshot.complete ? 'Based on loaded account balances' : undefined
      }
    >
      {value}
    </span>
  )
}
