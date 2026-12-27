import {
  estimateSpreadFundingMs,
  isTerminalDelivery,
  TASK_FUNDING_MAX_LEGS,
  type TaskDelivery,
  type TaskFundingLeg,
  type TaskFundingLoop
} from '@/core/services/task-funding'
import type { Translator } from '@/i18n/translator'
import {
  formatBaseUnitDecimalAmount,
  isAmountDraft,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { taskAddressCount } from './task-authorizations'
import type { TaskFundingLoopView, TaskFundingReviewRequest } from './task-funding-client'

export const TASK_FUNDING_DECIMALS = Object.freeze({ sol: 9, usdc: 6, bnb: 18 })
export const TASK_FUNDING_SYMBOLS = Object.freeze({ sol: 'SOL', usdc: 'USDC', bnb: 'BNB' })
export const TASK_FUNDING_WORK_SHARE_BPS = 5_000

export interface TaskFundingForm {
  readonly legCount: string
  readonly principal: 'sol' | 'usdc' | 'bnb'
  readonly total: string
  readonly gasPerLeg: string
  readonly release: 'immediate' | 'spread'
  readonly windowMinutes: string
  readonly slippagePercent: string
  readonly drill: boolean
}

export const DEFAULT_TASK_FUNDING_FORM: TaskFundingForm = Object.freeze({
  legCount: '10',
  principal: 'sol',
  total: '',
  gasPerLeg: '0.01',
  release: 'spread',
  windowMinutes: '20',
  slippagePercent: '0.5',
  drill: false
})

/** Turns the form into a request, or returns the first problem to show the user. */
export function buildTaskFundingRequest(
  form: TaskFundingForm,
  t: Translator
): Readonly<{ request: TaskFundingReviewRequest } | { error: string }> {
  const legCount = Number(form.legCount)
  if (!Number.isSafeInteger(legCount) || legCount < 1 || legCount > TASK_FUNDING_MAX_LEGS) {
    return { error: t('tasks.addressRange', { max: TASK_FUNDING_MAX_LEGS }) }
  }
  let totalRaw: string
  let gasLamportsPerLeg: string | undefined
  try {
    totalRaw = parseDisplayUnitAmount(form.total, TASK_FUNDING_DECIMALS[form.principal])
    if (BigInt(totalRaw) === 0n) return { error: t('tasks.enterAmount') }
    if (form.principal === 'usdc') {
      gasLamportsPerLeg = parseDisplayUnitAmount(form.gasPerLeg, TASK_FUNDING_DECIMALS.sol)
      if (BigInt(gasLamportsPerLeg) === 0n) return { error: t('tasks.enterGas') }
    }
  } catch {
    return { error: t('swap.invalidAmount') }
  }
  const windowMinutes = Number(form.windowMinutes)
  if (
    form.release === 'spread' &&
    (!Number.isSafeInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 50)
  ) {
    return { error: t('tasks.spreadRange') }
  }
  if (!form.slippagePercent || !isAmountDraft(form.slippagePercent)) {
    return { error: t('tasks.slippageRange') }
  }
  const slippage = Number(form.slippagePercent)
  if (!Number.isFinite(slippage) || slippage < 0 || slippage > 5) {
    return { error: t('tasks.slippageRange') }
  }
  return {
    request: {
      legCount,
      principal: form.principal,
      totalRaw,
      ...(gasLamportsPerLeg ? { gasLamportsPerLeg } : {}),
      release:
        form.release === 'spread'
          ? { mode: 'spread', windowMs: windowMinutes * 60_000 }
          : { mode: 'immediate', windowMs: 0 },
      slippageBps: Math.round(slippage * 100),
      ...(form.drill ? { drill: true } : {})
    }
  }
}

/** About how long the chosen spread takes for the chosen number of task addresses. */
export function spreadEstimateLabel(form: TaskFundingForm, t: Translator): string | null {
  const legCount = Number(form.legCount)
  const windowMinutes = Number(form.windowMinutes)
  if (
    form.release !== 'spread' ||
    !Number.isSafeInteger(legCount) ||
    legCount < 1 ||
    legCount > TASK_FUNDING_MAX_LEGS ||
    !Number.isSafeInteger(windowMinutes) ||
    windowMinutes < 1 ||
    windowMinutes > 50
  ) {
    return null
  }
  const minutes = Math.ceil(estimateSpreadFundingMs(legCount, windowMinutes * 60_000) / 60_000)
  return t('tasks.spreadEstimate', { minutes, addresses: taskAddressCount(legCount, t) })
}

export function formatTaskAmount(raw: string, decimals: number, symbol: string): string {
  return `${formatBaseUnitDecimalAmount(raw, decimals)} ${symbol}`
}

export function formatLatency(milliseconds: number | null, t: Translator): string {
  if (milliseconds === null) return '—'
  return milliseconds < 60_000
    ? t('tasks.seconds', { seconds: Math.round(milliseconds / 1_000) })
    : t('tasks.minutesSeconds', {
        minutes: Math.floor(milliseconds / 60_000),
        seconds: Math.round((milliseconds % 60_000) / 1_000)
      })
}

export function deliveryLabel(delivery: TaskDelivery, now: number, t: Translator): string {
  switch (delivery.state) {
    case 'planned':
      if (delivery.releaseAt === 0) return t('tasks.awaitingApproval')
      if (delivery.releaseAt > now) return t('tasks.scheduled')
      return delivery.attempts.length > 0 ? t('tasks.retrying') : t('tasks.sending')
    case 'submitted':
      return t('tasks.inTransit')
    case 'arrived':
      return t('tasks.arrived')
    case 'refunded':
      return t('tasks.stayed')
    case 'cancelled':
      return t('tasks.cancelled')
  }
}

const BLOCK_LABELS = Object.freeze({
  'token-account-locked': 'tasks.locked',
  'unswappable-token': 'tasks.unswappable',
  dust: 'tasks.belowMinimum',
  'refunded-repeatedly': 'tasks.refunded'
})

export function unwindLabel(leg: TaskFundingLeg, t: Translator): string {
  if (leg.pending) {
    const labels = {
      'work-swap': 'tasks.swapping',
      trade: 'tasks.trading',
      'swap-back': 'tasks.swappingBack',
      close: 'tasks.closingAccounts',
      sweep: 'tasks.returning',
      approve: 'tasks.approvingToken',
      'zec-swap': 'tasks.swappingBnb'
    } as const
    return t(labels[leg.pending.kind])
  }
  switch (leg.unwind.state) {
    case 'idle':
      return leg.worked ? t('tasks.swapped') : leg.work ? t('tasks.swapQueued') : ''
    case 'active':
      return t('tasks.preparing')
    case 'depositing':
      return t('tasks.returning')
    case 'swept':
      return t('tasks.retiring')
    case 'retired':
      return t('tasks.retired')
    case 'blocked':
      return t(BLOCK_LABELS[leg.unwind.blockedReason ?? 'dust'])
  }
}

export function loopStageLabel(loop: TaskFundingLoop, t: Translator): string {
  switch (loop.stage) {
    case 'review':
      return t('tasks.waitingApproval')
    case 'funding': {
      if (loop.endRequestedAt !== undefined) return t('tasks.endingPending')
      if (loop.pause) return t('tasks.pausedLate')
      const deliveries = loop.legs.flatMap(leg => leg.deliveries)
      if (!deliveries.every(isTerminalDelivery)) return t('tasks.arriving')
      return deliveries.every(delivery => delivery.state === 'arrived')
        ? t('tasks.funded')
        : t('tasks.partlyFunded')
    }
    case 'unwinding':
      return t('tasks.returning')
    case 'closed':
      return t('tasks.returned')
  }
}

export function canStartWork(loop: TaskFundingLoop): boolean {
  return (
    loop.stage === 'funding' &&
    // BSC task legs have no work swap yet.
    loop.evmChainId === undefined &&
    loop.legs.some(
      leg =>
        !leg.worked &&
        !leg.work &&
        !leg.pending &&
        leg.deliveries.some(
          delivery => delivery.kind === 'principal' && delivery.state === 'arrived'
        )
    )
  )
}

/** Measurements for the Go/No-Go record; addresses and signatures stay out of it. */
export function taskFundingReport(view: TaskFundingLoopView): string {
  const { loop } = view
  return JSON.stringify(
    {
      loopId: loop.loopId,
      stage: loop.stage,
      principal: loop.principal.symbol,
      legs: loop.legs.length,
      release: loop.release,
      approvedAt: loop.approvedAt ?? null,
      closedAt: loop.closedAt ?? null,
      deliveries: loop.legs.flatMap(leg =>
        leg.deliveries.map(delivery => ({
          leg: leg.legIndex,
          kind: delivery.kind,
          state: delivery.state,
          amountRaw: delivery.amountRaw,
          attempts: delivery.attempts.map(attempt => ({
            outcome: attempt.outcome ?? null,
            failureStatus: attempt.failureStatus ?? null,
            receivedRaw: attempt.receivedRaw ?? null,
            latencyMs:
              attempt.arrivedAt !== undefined && attempt.submittedAt !== undefined
                ? attempt.arrivedAt - attempt.submittedAt
                : null
          }))
        }))
      ),
      latency: view.latency,
      friction: view.friction
    },
    null,
    2
  )
}
