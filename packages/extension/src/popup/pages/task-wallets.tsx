import { useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { TaskWalletLeg, TaskWalletTask } from '@/services/task/task-wallets'
import { useTranslation } from '@/i18n'
import { presentError } from '@/lib/errors'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount, formatTokenQuantity } from '@/lib/number-format'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useDialog, type DialogOptions } from '@/popup/hooks/useDialog'
import { useTaskWallets } from '@/popup/hooks/useTaskWallets'
import {
  formatTimeOfDay,
  revokeTaskAuthorization,
  revokeTaskConfirm
} from '@/services/task/task-authorizations'
import { taskFundingClient } from '@/services/task/task-funding-client'
import {
  continueTaskConfirm,
  returnToShieldConfirm,
  TASK_WALLET_LEG_LABELS,
  taskWalletBlockedReason,
  taskWalletFunding,
  taskWalletOriginLabel,
  taskWalletPauseText,
  taskWalletPermissionLeft,
  taskWalletTaskStatus,
  taskWalletTaskTitle
} from '@/services/task/task-wallets-presentation'
import { toast } from '@/store/toast-store'

// Each poll also moves live tasks forward, so returns keep going while the page is open.
const POLL_MS = 8_000

function explorer(chain: TaskWalletTask['chain'], kind: 'account' | 'token', id: string): string {
  if (chain === 'bsc')
    return `https://bscscan.com/${kind === 'account' ? 'address' : 'token'}/${id}`
  return `https://solscan.io/${kind}/${id}`
}

// Rounded to what fits the panel; the exact amount stays in the tooltip.
function Amount({ raw, decimals, symbol }: { raw: string; decimals: number; symbol: string }) {
  const exact = formatBaseUnitDecimalAmount(raw, decimals)
  return (
    <span className="min-w-0 truncate tabular-nums" title={`${exact}${symbol ? ` ${symbol}` : ''}`}>
      {formatTokenQuantity(exact)}
      {symbol ? ` ${symbol}` : ''}
    </span>
  )
}

function clock(at: number, locale: string): string {
  return new Date(at).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function LegRow({
  task,
  leg,
  now
}: {
  readonly task: TaskWalletTask
  readonly leg: TaskWalletLeg
  readonly now: number
}) {
  const { t, locale } = useTranslation()
  const waiting = leg.returnAfter !== null && leg.returnAfter > now
  const blocked = taskWalletBlockedReason(leg, t)
  return (
    <li className="space-y-1 rounded-lg bg-white/[0.03] px-3 py-2">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="shrink-0 font-medium whitespace-nowrap">
          {t('tasks.address', { number: leg.legIndex + 1 })}
        </span>
        <span className="ml-auto text-right text-muted">
          {waiting
            ? t('tasks.returnsAt', { time: formatTimeOfDay(leg.returnAfter!, locale) })
            : t(TASK_WALLET_LEG_LABELS[leg.state])}
        </span>
      </div>
      {blocked && <p className="text-xs text-warning">{blocked}</p>}
      <a
        href={explorer(task.chain, 'account', leg.address)}
        target="_blank"
        rel="noreferrer noopener"
        className="block font-mono text-xs text-muted hover:text-foreground hover:underline"
        title={leg.address}
      >
        {formatSortAddress(leg.address)}
      </a>
      {leg.state === 'retired' ? null : leg.lamports === null ? (
        <p className="text-xs text-muted">{t('tasks.balanceUnavailable')}</p>
      ) : (
        <div className="space-y-0.5 text-sm">
          <div className="flex justify-between gap-3">
            <span>{task.nativeSymbol}</span>
            <Amount raw={leg.lamports} decimals={task.nativeDecimals} symbol="" />
          </div>
          {leg.toShieldRaw !== '0' ? (
            <div className="flex justify-between gap-3 text-amber-200">
              <span>{t('tasks.toShield')}</span>
              <Amount
                raw={leg.toShieldRaw}
                decimals={task.nativeDecimals}
                symbol={task.nativeSymbol}
              />
            </div>
          ) : null}
          {leg.tokens.map(token => (
            <div key={token.mint} className="flex justify-between gap-3">
              <a
                href={explorer(task.chain, 'token', token.mint)}
                target="_blank"
                rel="noreferrer noopener"
                className="hover:underline"
                title={token.mint}
              >
                {token.symbol ?? formatSortAddress(token.mint)}
              </a>
              <Amount raw={token.amountRaw} decimals={token.decimals} symbol="" />
            </div>
          ))}
        </div>
      )}
    </li>
  )
}

function TaskCard({
  task,
  accountKey,
  now,
  onChanged
}: {
  readonly task: TaskWalletTask
  readonly accountKey: string
  readonly now: number
  readonly onChanged: () => void
}) {
  const { t, locale } = useTranslation()
  const { confirm } = useDialog()
  const [busy, setBusy] = useState<'return' | 'continue' | 'revoke' | null>(null)
  const ask = async (
    kind: NonNullable<typeof busy>,
    question: DialogOptions,
    act: () => Promise<unknown>,
    failure: string
  ) => {
    if (!(await confirm(question))) return
    setBusy(kind)
    try {
      await act()
      onChanged()
    } catch (cause) {
      toast.error(presentError(cause, t, failure))
    } finally {
      setBusy(null)
    }
  }
  const returnToShield = () =>
    ask(
      'return',
      returnToShieldConfirm(task.chain, task.legs.length, task.recoveredAt !== undefined, t),
      () => taskFundingClient.endTask(task.loopId),
      t('tasks.returnFailed')
    )
  const resume = () =>
    ask(
      'continue',
      continueTaskConfirm(task, t),
      () => taskFundingClient.continueTask(task.loopId),
      t('tasks.continueFailed')
    )
  const revoke = () =>
    ask(
      'revoke',
      revokeTaskConfirm(task.taskSequence, t),
      () => revokeTaskAuthorization(accountKey, task.taskSequence, t),
      t('tasks.revokeFailed')
    )
  const paused = taskWalletPauseText(task, t)
  const funding = taskWalletFunding(task, t, locale)
  const { permission } = task
  const permissionLeft = taskWalletPermissionLeft(task, now, t)
  return (
    <section className="space-y-3 rounded-xl border border-white/10 bg-card p-4">
      <header className="space-y-0.5">
        <div className="flex items-center gap-2">
          <h2 className="font-medium">{taskWalletTaskTitle(task, t)}</h2>
          <span className="ml-auto text-xs text-muted">{taskWalletTaskStatus(task, t)}</span>
        </div>
        <p className="text-xs text-muted">
          {taskWalletOriginLabel(task, t)} ·{' '}
          {t('tasks.startedAt', { time: clock(task.createdAt, locale) })}
        </p>
      </header>

      <dl className="space-y-1 text-sm">
        <Row label={t('tasks.sentFromShield')}>
          <Amount
            raw={task.fundedRaw}
            decimals={task.shieldCoin?.decimals ?? task.principalDecimals}
            symbol={task.shieldCoin?.symbol ?? task.principalSymbol}
          />
        </Row>
        {funding ? (
          <>
            <Row label={t('tasks.stillInShield')}>{funding.left}</Row>
            <Row label={t('tasks.funding')}>{funding.end}</Row>
          </>
        ) : null}
        {task.returnedRaw !== '0' || task.stage !== 'funding' ? (
          <Row label={t('tasks.backInShield')}>
            <Amount
              raw={task.returnedRaw}
              decimals={task.shieldCoin?.decimals ?? task.nativeDecimals}
              symbol={task.shieldCoin?.symbol ?? task.nativeSymbol}
            />
          </Row>
        ) : null}
        {task.toShieldRaw !== '0' ? (
          <Row label={t('tasks.toShield')}>
            <Amount
              raw={task.toShieldRaw}
              decimals={task.nativeDecimals}
              symbol={task.nativeSymbol}
            />
          </Row>
        ) : null}
        {permission && permissionLeft === null && task.stage === 'funding' ? (
          <Row label={t('tasks.tradingAllowed')}>{t('tasks.permissionEnded')}</Row>
        ) : null}
      </dl>

      {permission && permissionLeft !== null && task.stage !== 'closed' ? (
        <section
          aria-label={t('tasks.tradingAllowed')}
          className="space-y-1 rounded-lg bg-white/[0.03] px-3 py-2 text-sm"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-medium">{t('tasks.tradingAllowed')}</h3>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('tasks.revokeTask', { number: task.taskSequence })}
              onClick={() => void revoke()}
              isLoading={busy === 'revoke'}
              disabled={busy !== null}
              className="shrink-0 bg-wallet-surface text-danger hover:bg-wallet-selected hover:text-danger"
            >
              {t('tasks.revoke')}
            </Button>
          </div>
          <dl className="space-y-1">
            {/* The amount names its coin: BNB, or ZEC when the site buys with bnbZEC. */}
            <Row label={t('tasks.leftToSpend')}>{permissionLeft}</Row>
            <Row label={t('tasks.ends')}>{clock(permission.expiresAt, locale)}</Row>
          </dl>
        </section>
      ) : null}
      {paused ? (
        <p className="rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-muted">{paused}</p>
      ) : null}
      {task.notice ? (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-300">{task.notice}</p>
      ) : null}

      {task.stage !== 'closed' ? (
        <ul className="space-y-2">
          {task.legs.map(leg => (
            <LegRow key={leg.legIndex} task={task} leg={leg} now={now} />
          ))}
        </ul>
      ) : null}

      {task.stage === 'funding' ? (
        <div className="flex gap-2">
          {paused ? (
            <Button
              variant="outline"
              className="flex-1"
              disabled={busy !== null}
              onClick={() => void resume()}
            >
              {busy === 'continue' ? t('tasks.continuing') : t('common.continue')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            className="flex-1"
            disabled={!task.canReturn || busy !== null}
            onClick={() => void returnToShield()}
          >
            {busy === 'return' ? t('tasks.starting') : t('tasks.returnAll')}
          </Button>
        </div>
      ) : null}
      {task.stage === 'unwinding' && task.legs.some(leg => leg.returnAfter !== null) ? (
        <p className="text-xs text-muted">{t('tasks.returnInProgress')}</p>
      ) : null}
      {task.status === 'ending' ? (
        <p className="text-xs text-muted">{t('tasks.waitingToReturn')}</p>
      ) : null}
    </section>
  )
}

export function TaskWallets() {
  const { t } = useTranslation()
  const { overview, error, refresh } = useTaskWallets({
    enabled: true,
    pollMs: POLL_MS,
    advance: true
  })
  const now = Date.now()
  const live = overview?.tasks.filter(task => task.stage !== 'closed') ?? []
  const closed = overview?.tasks.filter(task => task.stage === 'closed') ?? []
  const card = (task: TaskWalletTask) => (
    <TaskCard
      key={task.loopId}
      task={task}
      accountKey={overview!.accountKey}
      now={now}
      onChanged={() => void refresh()}
    />
  )

  return (
    <div className="page-container">
      <PageHeader title={t('settings.tasks')} showBack />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-5">
        <p className="text-xs text-muted">{t('tasks.overview')}</p>
        {error ? <InlineError message={error} onRetry={() => void refresh()} /> : null}
        {overview === null && !error ? (
          <ListSkeleton rows={2} card label={t('tasks.loadingAddresses')} />
        ) : null}
        {overview !== null && live.length === 0 && closed.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted">
            <Icon icon="lucide:layers" width={28} />
            {t('tasks.noFunds')}
          </div>
        ) : null}
        {live.map(card)}
        {closed.length > 0 ? (
          <>
            <h2 className="pt-2 text-xs font-medium tracking-wide text-muted uppercase">
              {t('tasks.recentReturns')}
            </h2>
            {closed.map(card)}
          </>
        ) : null}
      </div>
    </div>
  )
}
