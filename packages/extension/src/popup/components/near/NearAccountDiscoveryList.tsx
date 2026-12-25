import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation } from '@/i18n'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import { Button } from '@/popup/components/ui/button'
import { cn } from '@/lib/utils'
import {
  nearDiscoveryAccountSubtitle,
  nearDiscoveryEmptyView,
  nearDiscoveryRowView,
  nextNearDiscoverySelection,
  type NearDiscoveryAccount,
  type NearDiscoveryBalanceView,
  type NearDiscoveryEmptyState,
  type NearDiscoveryEmptyView,
  type NearDiscoveryMode
} from './near-account-ui-model'

export function NearAccountDiscoveryList({
  mode,
  accounts,
  selectedAccountIds,
  onSelectedAccountIdsChange,
  truncated = false,
  emptyState,
  onRetryBalance,
  onCreateNamedAccount,
  onUseImplicitAccount
}: {
  readonly mode: NearDiscoveryMode
  readonly accounts: readonly NearDiscoveryAccount[]
  readonly selectedAccountIds: readonly string[]
  readonly onSelectedAccountIdsChange: (accountIds: readonly string[]) => void
  readonly truncated?: boolean
  readonly emptyState?: Omit<NearDiscoveryEmptyState, 'truncated'>
  readonly onRetryBalance: (accountId: string) => void
  readonly onCreateNamedAccount: () => void
  readonly onUseImplicitAccount: () => void
}) {
  const { t } = useTranslation()
  const empty =
    accounts.length === 0 && emptyState
      ? nearDiscoveryEmptyView({ ...emptyState, truncated })
      : null

  return (
    <div className="space-y-3">
      {empty ? (
        <DiscoveryEmpty
          view={empty}
          onCreateNamedAccount={onCreateNamedAccount}
          onUseImplicitAccount={onUseImplicitAccount}
        />
      ) : (
        <>
          <div
            role={mode === 'single' ? 'radiogroup' : 'group'}
            aria-label={t('onboarding.nearDiscoveryAccounts')}
            className="space-y-1.5"
          >
            {accounts.map(account => (
              <DiscoveryRow
                key={account.accountId}
                mode={mode}
                account={account}
                selected={discoveryRowSelected(account, selectedAccountIds)}
                selectedAccountIds={selectedAccountIds}
                onSelectedAccountIdsChange={onSelectedAccountIdsChange}
                onRetryBalance={onRetryBalance}
              />
            ))}
          </div>
          {truncated && (
            <p className="text-xs text-muted">{t('onboarding.nearDiscoveryTruncated')}</p>
          )}
        </>
      )}
    </div>
  )
}

function DiscoveryEmpty({
  view,
  onCreateNamedAccount,
  onUseImplicitAccount
}: {
  readonly view: NearDiscoveryEmptyView
  readonly onCreateNamedAccount: () => void
  readonly onUseImplicitAccount: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      {view.titleKey && (
        <p className="text-base font-medium text-foreground">{t(`onboarding.${view.titleKey}`)}</p>
      )}
      <p className="text-sm leading-relaxed text-muted">{t(`onboarding.${view.messageKey}`)}</p>
      {view.showTruncation && (
        <p className="text-xs text-muted">{t('onboarding.nearDiscoveryTruncated')}</p>
      )}
      {view.showCreateNamed && (
        <Button type="button" className="h-[45px] w-full" onClick={onCreateNamedAccount}>
          {t('onboarding.nearCreateNamedAccount')}
        </Button>
      )}
      {view.showUseImplicit && (
        <Button
          type="button"
          variant="link"
          className="h-auto w-full"
          onClick={onUseImplicitAccount}
        >
          {t('onboarding.nearUseImplicitAccount')}
        </Button>
      )}
    </div>
  )
}

function discoveryRowSelected(
  account: NearDiscoveryAccount,
  selectedAccountIds: readonly string[]
): boolean {
  if (!selectedAccountIds.includes(account.accountId)) return false
  return !nearDiscoveryRowView(account).disabled
}

function DiscoveryRow({
  mode,
  account,
  selected,
  selectedAccountIds,
  onSelectedAccountIdsChange,
  onRetryBalance
}: {
  readonly mode: NearDiscoveryMode
  readonly account: NearDiscoveryAccount
  readonly selected: boolean
  readonly selectedAccountIds: readonly string[]
  readonly onSelectedAccountIdsChange: (accountIds: readonly string[]) => void
  readonly onRetryBalance: (accountId: string) => void
}) {
  const { t } = useTranslation()
  const row = nearDiscoveryRowView(account)
  const title = row.primaryLabelKey ? t(`onboarding.${row.primaryLabelKey}`) : row.primaryText
  const disabled = row.disabled

  return (
    <div className={discoveryCardClass(selected, disabled)}>
      <button
        type="button"
        role={mode === 'single' ? 'radio' : 'checkbox'}
        aria-checked={selected}
        disabled={disabled}
        className="flex min-h-14 w-full items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => {
          const next = nextNearDiscoverySelection(mode, selectedAccountIds, account)
          if (next !== selectedAccountIds) onSelectedAccountIdsChange(next)
        }}
      >
        <SelectionMark selected={selected} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2 text-xs">
            <span
              className="min-w-0 truncate font-medium text-foreground"
              title={account.accountId}
            >
              {title}
            </span>
            <DiscoveryBalance balance={row.balance} />
          </span>
          <span className="mt-0.5 block font-mono text-xs text-muted" title={account.accountId}>
            {nearDiscoveryAccountSubtitle(account.accountId)}
          </span>
        </span>
      </button>
      {row.hintKey && <p className="mt-1 text-xs text-danger">{t(`onboarding.${row.hintKey}`)}</p>}
      {row.balance.status === 'error' && (
        <InlineError
          className="mt-1"
          message={t('onboarding.nearBalanceUnavailable')}
          retryLabel={t('common.retry')}
          onRetry={() => onRetryBalance(account.accountId)}
        />
      )}
    </div>
  )
}

function DiscoveryBalance({ balance }: { readonly balance: NearDiscoveryBalanceView }) {
  const { t } = useTranslation()
  if (balance.status === 'added') {
    return <span className="shrink-0 text-xs text-muted">{t('onboarding.nearAdded')}</span>
  }
  if (balance.status === 'loading') return <BalanceSkeleton />
  if (balance.status === 'error') {
    return (
      <span className="shrink-0 text-xs text-muted" aria-hidden="true">
        —
      </span>
    )
  }
  return <span className="shrink-0 text-xs text-muted">{balance.text}</span>
}

function SelectionMark({ selected }: { readonly selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full border-2',
        selected ? 'border-primary' : 'border-muted'
      )}
    >
      {selected && <span className="size-2 rounded-full bg-primary" />}
    </span>
  )
}

function discoveryCardClass(selected: boolean, disabled: boolean) {
  return cn(
    'w-full rounded-xl border px-3 text-left transition-colors',
    !disabled && 'hover:border-muted',
    selected && !disabled ? 'border-primary bg-primary/5' : 'border-border bg-card'
  )
}
