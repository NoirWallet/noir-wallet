import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { TaskFundingLeg } from '@/core/services/task-funding'
import { canEndTask } from '@/core/services/task-funding/task-wallets'
import { formatSortAddress } from '@/lib/format'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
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
  const [form, setForm] = useState<TaskFundingForm>(DEFAULT_TASK_FUNDING_FORM)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const spreadEstimate = spreadEstimateLabel(form)
  const update = (patch: Partial<TaskFundingForm>) => {
    setForm(current => ({ ...current, ...patch }))
    setError(null)
  }
  const submit = async () => {
    const built = buildTaskFundingRequest(form)
    if ('error' in built) {
      setError(built.error)
      return
    }
    setBusy(true)
    try {
      await taskFundingClient.createReview(built.request)
      onCreated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to prepare the review')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-white/10 bg-card p-4">
      <Field label="Number of task addresses (1–10)">
        <Input
          inputMode="numeric"
          value={form.legCount}
          onChange={event => update({ legCount: event.target.value.trim() })}
        />
      </Field>
      <Choice
        label="Asset"
        value={form.principal}
        options={[
          { value: 'sol', label: 'SOL' },
          { value: 'usdc', label: 'USDC' },
          { value: 'bnb', label: 'BNB · BSC' }
        ]}
        onChange={principal => update({ principal })}
      />
      <Field label={`Total from Shield (${TASK_FUNDING_SYMBOLS[form.principal]})`}>
        <Input
          inputMode="decimal"
          placeholder="0.0"
          value={form.total}
          onChange={event => update({ total: event.target.value.trim() })}
        />
      </Field>
      {form.principal === 'usdc' && (
        <Field label="SOL for fees per address">
          <Input
            inputMode="decimal"
            value={form.gasPerLeg}
            onChange={event => update({ gasPerLeg: event.target.value.trim() })}
          />
        </Field>
      )}
      <Choice
        label="Delivery"
        value={form.release}
        options={[
          { value: 'immediate', label: 'All at once' },
          { value: 'spread', label: 'Spread out' }
        ]}
        onChange={release => update({ release })}
      />
      {form.release === 'spread' && (
        <Field label="Spread over (minutes, keep the wallet unlocked)">
          <Input
            inputMode="numeric"
            value={form.windowMinutes}
            onChange={event => update({ windowMinutes: event.target.value.trim() })}
          />
          {spreadEstimate && <span className="text-xs text-muted">{spreadEstimate}</span>}
        </Field>
      )}
      <Field label="Max slippage (%)">
        <Input
          inputMode="decimal"
          value={form.slippagePercent}
          onChange={event => update({ slippagePercent: event.target.value.trim() })}
        />
      </Field>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted">Testing options</summary>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={form.drill}
            onCheckedChange={checked => update({ drill: checked === true })}
            aria-label="Fallback drill"
          />
          <span className="text-muted">
            Fallback drill: hold one delivery unsigned for 2 min, then send it again
          </span>
        </label>
      </details>
      {error && <InlineError message={error} />}
      <Button className="w-full" isLoading={busy} onClick={() => void submit()}>
        Review funding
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
  const { loop } = view
  return (
    <li className="space-y-1 border-t border-white/10 px-4 py-2 text-sm first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs" title={leg.address}>
          Task address {leg.legIndex + 1} · {formatSortAddress(leg.address)}
        </span>
        <span className="text-xs text-muted">{unwindLabel(leg)}</span>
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
              {deliveryLabel(delivery, now)}
              {arrival?.arrivedAt !== undefined && arrival.submittedAt !== undefined
                ? ` · ${formatLatency(arrival.arrivedAt - arrival.submittedAt)}`
                : ''}
            </span>
          </div>
        )
      })}
      {leg.unwind.state === 'blocked' && leg.unwind.blockedReason !== 'refunded-repeatedly' && (
        <Button size="xs" variant="outline" disabled={busy} onClick={onRetry}>
          Try again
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
  const { loop } = view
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
    <section
      aria-label={`Task #${loop.taskSequence}`}
      className="rounded-xl border border-white/10 bg-card"
    >
      <header className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
        <div className="min-w-0">
          <p className="truncate text-base font-medium">
            Task #{loop.taskSequence} · {loop.legs.length} × {loop.principal.symbol}
          </p>
          <p className="text-xs text-muted">{loopStageLabel(loop)}</p>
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
              void run(() => taskFundingClient.retryLeg(loop.loopId, leg.legIndex), 'Retry failed')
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
                  'Approval failed'
                )
              }
            >
              {expiresIn === 0
                ? 'Review expired'
                : `Approve · ${Math.ceil(expiresIn / 60_000)} min`}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(() => taskFundingClient.discard(loop.loopId), 'Unable to discard')
              }
            >
              Discard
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
                'Swap failed'
              )
            }
          >
            Swap half on each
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
                  loop.legs.length
                )
              ).then(accepted =>
                accepted
                  ? run(() => taskFundingClient.endTask(loop.loopId), 'Unable to close')
                  : undefined
              )
            }
          >
            Return to Shield
          </Button>
        )}
      </div>
      {loop.stage !== 'review' && (
        <details className="border-t border-white/10 px-4 py-3 text-sm">
          <summary className="cursor-pointer text-muted">Measurements</summary>
          <div className="space-y-2 pt-2">
            {view.latency.arrivals > 0 && (
              <div className="flex justify-between">
                <span className="text-muted">Arrival time</span>
                <span className="tabular-nums">
                  P50 {formatLatency(view.latency.p50Ms)} · P95 {formatLatency(view.latency.p95Ms)}
                </span>
              </div>
            )}
            {view.friction && (
              <dl className="space-y-1">
                <div className="flex justify-between">
                  <dt className="text-muted">One-way friction</dt>
                  <dd className="tabular-nums">{view.friction.oneWayBps.toFixed(2)} bps</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">Smallest split within 0.60%</dt>
                  <dd className="tabular-nums">
                    {view.friction.minimumSplitRaw
                      ? formatTaskAmount(
                          view.friction.minimumSplitRaw,
                          loop.principal.decimals,
                          loop.principal.symbol
                        )
                      : 'Not reachable'}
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
                  .then(() => toast.success('Report copied'))
                  .catch(() => toast.error('Unable to copy the report'))
              }
            >
              Copy report
            </Button>
          </div>
        </details>
      )}
    </section>
  )
}

export function TaskFunding() {
  const [views, setViews] = useState<readonly TaskFundingLoopView[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const request = useRef(0)

  const refresh = useCallback(async (advance: boolean) => {
    const current = ++request.current
    try {
      const next = advance ? await taskFundingClient.tick() : await taskFundingClient.list()
      if (current !== request.current) return
      setViews(next)
      setLoadError(null)
      setNow(Date.now())
    } catch (cause) {
      if (current === request.current) {
        setLoadError(cause instanceof Error ? cause.message : 'Unable to load task funding')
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
      <PageHeader title="Task Funding" showBack />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-5">
        {views === null && !loadError ? (
          <ListSkeleton rows={2} card label="Loading task funding" />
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
                New funding round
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
