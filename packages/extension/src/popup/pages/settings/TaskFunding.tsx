import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { TaskFundingLeg } from '@/core/services/task-funding'
import { canEndTask } from '@/core/services/task-funding/task-wallets'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import { Input } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useDialog } from '@/popup/hooks/useDialog'
import { taskFundingClient, type TaskFundingLoopView } from '@/popup/services/task-funding-client'
import {
  buildTaskFundingRequest,
  canStartWork,
  DEFAULT_TASK_FUNDING_FORM,
  deliveryLabel,
  formatLatency,
  formatTaskAmount,
  loopStageLabel,
  spreadEstimateLabel,
  taskFundingReport,
  TASK_FUNDING_DECIMALS,
  TASK_FUNDING_SYMBOLS,
  TASK_FUNDING_WORK_SHARE_BPS,
  unwindLabel,
  type TaskFundingForm
} from '@/popup/services/task-funding-presentation'
import { returnToShieldConfirm } from '@/popup/services/task-wallets-presentation'
import { toast } from '@/store/toast-store'

// Each poll also advances the loops, so deliveries and sweeps keep moving while the page is open.
const POLL_MS = 8_000

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted">{label}</span>
      {children}
    </label>
  )
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  readonly label: string
  readonly value: T
  readonly options: readonly Readonly<{ value: T; label: string }>[]
  readonly onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1 text-sm">
      <span className="text-muted">{label}</span>
      <div className="flex gap-2">
        {options.map(option => (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant={option.value === value ? 'default' : 'outline'}
            className="flex-1"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

function CreateForm({ onCreated }: { readonly onCreated: () => void }) {
  const { t } = useTranslation()
  const [form, setForm] = useState<TaskFundingForm>(DEFAULT_TASK_FUNDING_FORM)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const spreadEstimate = spreadEstimateLabel(form, t)
  const update = (patch: Partial<TaskFundingForm>) => {
    setForm(current => ({ ...current, ...patch }))
    setError(null)
  }
  const submit = async () => {
    const built = buildTaskFundingRequest(form, t)
    if ('error' in built) {
      setError(built.error)
      return
    }
    setBusy(true)
    try {
      await taskFundingClient.createReview(built.request)
      onCreated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('tasks.prepareFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-white/10 bg-card p-4">
      <Field label={t('tasks.addressField')}>
        <Input
          inputMode="numeric"
          value={form.legCount}
          onChange={event => update({ legCount: event.target.value.trim() })}
        />
      </Field>
      <Choice
        label={t('portfolio.asset')}
        value={form.principal}
        options={[
          { value: 'sol', label: 'SOL' },
          { value: 'usdc', label: 'USDC' },
          { value: 'bnb', label: 'BNB · BSC' }
        ]}
        onChange={principal => update({ principal })}
      />
      <Field label={t('tasks.totalFromShield', { symbol: TASK_FUNDING_SYMBOLS[form.principal] })}>
        <AmountInput
          as={Input}
          decimals={TASK_FUNDING_DECIMALS[form.principal]}
          placeholder="0.0"
          value={form.total}
          onValueChange={total => update({ total })}
        />
      </Field>
      {form.principal === 'usdc' && (
        <Field label={t('tasks.gasPerAddress')}>
          <AmountInput
            as={Input}
            decimals={TASK_FUNDING_DECIMALS.sol}
            value={form.gasPerLeg}
            onValueChange={gasPerLeg => update({ gasPerLeg })}
          />
        </Field>
      )}
      <Choice
        label={t('tasks.delivery')}
        value={form.release}
        options={[
          { value: 'immediate', label: t('tasks.simultaneous') },
          { value: 'spread', label: t('tasks.spread') }
        ]}
        onChange={release => update({ release })}
      />
      {form.release === 'spread' && (
        <Field label={t('tasks.spreadMinutes')}>
          <Input
            inputMode="numeric"
            value={form.windowMinutes}
            onChange={event => update({ windowMinutes: event.target.value.trim() })}
          />
          {spreadEstimate && <span className="text-xs text-muted">{spreadEstimate}</span>}
        </Field>
      )}
      <Field label={t('tasks.maxSlippage')}>
        <AmountInput
          as={Input}
          value={form.slippagePercent}
          onValueChange={slippagePercent => update({ slippagePercent })}
        />
      </Field>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted">{t('tasks.testing')}</summary>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={form.drill}
            onCheckedChange={checked => update({ drill: checked === true })}
            aria-label={t('tasks.drill')}
          />
          <span className="text-muted">{t('tasks.drillDescription')}</span>
        </label>
      </details>
      {error && <InlineError message={error} />}
      <Button className="w-full" isLoading={busy} onClick={() => void submit()}>
        {t('tasks.reviewFunding')}
      </Button>
    </section>
  )
}

function LegRow({
  view,
  leg,
  now,
  onRetry,
  busy
}: {
  readonly view: TaskFundingLoopView
  readonly leg: TaskFundingLeg
  readonly now: number
  readonly onRetry: () => void
  readonly busy: boolean
}) {
  const { t } = useTranslation()
  const { loop } = view
  return (
    <li className="space-y-1 border-t border-white/10 px-4 py-2 text-sm first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs" title={leg.address}>
          {t('tasks.address', { number: leg.legIndex + 1 })} · {formatSortAddress(leg.address)}
        </span>
        <span className="text-xs text-muted">{unwindLabel(leg, t)}</span>
      </div>
      {leg.deliveries.map(delivery => {
        const asset = delivery.kind === 'principal' ? loop.principal : loop.gas!
        const arrival = delivery.attempts.find(attempt => attempt.outcome === 'arrived')
        return (
          <div key={delivery.kind} className="flex items-center justify-between gap-2">
            <span className="tabular-nums">
              {formatTaskAmount(delivery.amountRaw, asset.decimals, asset.symbol)}
            </span>
            <span className="text-xs text-muted">
              {deliveryLabel(delivery, now, t)}
              {arrival?.arrivedAt !== undefined && arrival.submittedAt !== undefined
                ? ` · ${formatLatency(arrival.arrivedAt - arrival.submittedAt, t)}`
                : ''}
            </span>
          </div>
        )
      })}
      {leg.unwind.state === 'blocked' && leg.unwind.blockedReason !== 'refunded-repeatedly' && (
        <Button size="xs" variant="outline" disabled={busy} onClick={onRetry}>
          {t('send.tryAgain')}
        </Button>
      )}
    </li>
  )
}

function LoopCard({
  view,
  now,
  onChanged
}: {
  readonly view: TaskFundingLoopView
  readonly now: number
  readonly onChanged: (view?: TaskFundingLoopView) => void
}) {
  const { t } = useTranslation()
  const { loop } = view
  const title = t('tasks.task', { number: loop.taskSequence })
  const { confirm } = useDialog()
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<TaskFundingLoopView | void>, failure: string) => {
    setBusy(true)
    try {
      onChanged((await action()) ?? undefined)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : failure)
    } finally {
      setBusy(false)
    }
  }
  const expiresIn = Math.max(0, loop.reviewExpiresAt - now)
  return (
    <section aria-label={title} className="rounded-xl border border-white/10 bg-card">
      <header className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
        <div className="min-w-0">
          <p className="truncate text-base font-medium">
            {title} · {loop.legs.length} × {loop.principal.symbol}
          </p>
          <p className="text-xs text-muted">{loopStageLabel(loop, t)}</p>
        </div>
      </header>
      {view.notice && (
        <div className="px-4 pb-2">
          <InlineError message={view.notice} tone="warning" />
        </div>
      )}
      <ul>
        {loop.legs.map(leg => (
          <LegRow
            key={leg.legIndex}
            view={view}
            leg={leg}
            now={now}
            busy={busy}
            onRetry={() =>
              void run(
                () => taskFundingClient.retryLeg(loop.loopId, leg.legIndex),
                t('tasks.retryFailed')
              )
            }
          />
        ))}
      </ul>
      <div className="flex flex-wrap gap-2 border-t border-white/10 px-4 py-3">
        {loop.stage === 'review' && (
          <>
            <Button
              className="flex-1"
              isLoading={busy}
              disabled={expiresIn === 0}
              onClick={() =>
                void run(
                  () => taskFundingClient.approve(loop.loopId, loop.reviewFingerprint),
                  t('tasks.approvalFailed')
                )
              }
            >
              {expiresIn === 0
                ? t('tasks.expired')
                : t('tasks.approveIn', { minutes: Math.ceil(expiresIn / 60_000) })}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(() => taskFundingClient.discard(loop.loopId), t('tasks.discardFailed'))
              }
            >
              {t('tasks.discard')}
            </Button>
          </>
        )}
        {canStartWork(loop) && (
          <Button
            variant="outline"
            className="flex-1"
            disabled={busy}
            onClick={() =>
              void run(
                () => taskFundingClient.startWork(loop.loopId, TASK_FUNDING_WORK_SHARE_BPS),
                t('tasks.swapFailed')
              )
            }
          >
            {t('tasks.swapHalf')}
          </Button>
        )}
        {canEndTask(loop) && (
          <Button
            className="flex-1"
            disabled={busy}
            onClick={() =>
              void confirm(
                returnToShieldConfirm(
                  loop.legs.some(leg => leg.address.startsWith('0x')) ? 'bsc' : 'solana',
                  loop.legs.length,
                  false,
                  t
                )
              ).then(accepted =>
                accepted
                  ? run(() => taskFundingClient.endTask(loop.loopId), t('tasks.closeFailed'))
                  : undefined
              )
            }
          >
            {t('tasks.return')}
          </Button>
        )}
      </div>
      {loop.stage !== 'review' && (
        <details className="border-t border-white/10 px-4 py-3 text-sm">
          <summary className="cursor-pointer text-muted">{t('tasks.measurements')}</summary>
          <div className="space-y-2 pt-2">
            {view.latency.arrivals > 0 && (
              <div className="flex justify-between">
                <span className="text-muted">{t('tasks.arrivalTime')}</span>
                <span className="tabular-nums">
                  P50 {formatLatency(view.latency.p50Ms, t)} · P95{' '}
                  {formatLatency(view.latency.p95Ms, t)}
                </span>
              </div>
            )}
            {view.friction && (
              <dl className="space-y-1">
                <div className="flex justify-between">
                  <dt className="text-muted">{t('tasks.friction')}</dt>
                  <dd className="tabular-nums">{view.friction.oneWayBps.toFixed(2)} bps</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">{t('tasks.smallestSplit')}</dt>
                  <dd className="tabular-nums">
                    {view.friction.minimumSplitRaw
                      ? formatTaskAmount(
                          view.friction.minimumSplitRaw,
                          loop.principal.decimals,
                          loop.principal.symbol
                        )
                      : t('tasks.notReachable')}
                  </dd>
                </div>
              </dl>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void navigator.clipboard
                  .writeText(taskFundingReport(view))
                  .then(() => toast.success(t('tasks.copied')))
                  .catch(() => toast.error(t('tasks.copyFailed')))
              }
            >
              {t('tasks.copyReport')}
            </Button>
          </div>
        </details>
      )}
    </section>
  )
}

export function TaskFunding() {
  const { t } = useTranslation()
  const [views, setViews] = useState<readonly TaskFundingLoopView[] | null>(null)
  const [loadFailure, setLoadFailure] = useState<{ message: string | null } | null>(null)
  const loadError = loadFailure && (loadFailure.message ?? t('tasks.loadFundingFailed'))
  const [creating, setCreating] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const request = useRef(0)

  const refresh = useCallback(async (advance: boolean) => {
    const current = ++request.current
    try {
      const next = advance ? await taskFundingClient.tick() : await taskFundingClient.list()
      if (current !== request.current) return
      setViews(next)
      setLoadFailure(null)
      setNow(Date.now())
    } catch (cause) {
      if (current === request.current) {
        setLoadFailure({ message: cause instanceof Error ? cause.message : null })
      }
    }
  }, [])

  useEffect(() => {
    void refresh(false)
    const timer = window.setInterval(() => void refresh(true), POLL_MS)
    return () => {
      ++request.current
      window.clearInterval(timer)
    }
  }, [refresh])

  const live = views?.filter(view => view.loop.stage !== 'closed') ?? []
  const closed = views?.filter(view => view.loop.stage === 'closed') ?? []

  return (
    <div className="page-container">
      <PageHeader title={t('settings.taskFunding')} showBack />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-5">
        {views === null && !loadError ? (
          <ListSkeleton rows={2} card label={t('tasks.loadingFunding')} />
        ) : (
          <>
            {loadError && <InlineError message={loadError} onRetry={() => void refresh(false)} />}
            {creating || (views !== null && live.length === 0) ? (
              <CreateForm
                onCreated={() => {
                  setCreating(false)
                  void refresh(false)
                }}
              />
            ) : (
              <Button variant="outline" className="w-full" onClick={() => setCreating(true)}>
                {t('tasks.newRound')}
              </Button>
            )}
            {[...live, ...closed].map(view => (
              <LoopCard
                key={view.loop.loopId}
                view={view}
                now={now}
                onChanged={() => void refresh(false)}
              />
            ))}
          </>
        )}
      </div>
    </div>
  )
}
