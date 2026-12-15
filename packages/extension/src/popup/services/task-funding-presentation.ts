import {
  estimateSpreadFundingMs,
  isTerminalDelivery,
  TASK_FUNDING_MAX_LEGS,
  type TaskDelivery,
  type TaskFundingLeg,
  type TaskFundingLoop
} from '@/core/services/task-funding'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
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
  form: TaskFundingForm
): Readonly<{ request: TaskFundingReviewRequest } | { error: string }> {
  const legCount = Number(form.legCount)
  if (!Number.isSafeInteger(legCount) || legCount < 1 || legCount > TASK_FUNDING_MAX_LEGS) {
    return { error: `Use 1 to ${TASK_FUNDING_MAX_LEGS} task addresses` }
  }
  let totalRaw: string
  let gasLamportsPerLeg: string | undefined
  try {
    totalRaw = parseDisplayUnitAmount(form.total, TASK_FUNDING_DECIMALS[form.principal])
    if (BigInt(totalRaw) === 0n) return { error: 'Enter an amount' }
    if (form.principal === 'usdc') {
      gasLamportsPerLeg = parseDisplayUnitAmount(form.gasPerLeg, TASK_FUNDING_DECIMALS.sol)
      if (BigInt(gasLamportsPerLeg) === 0n) return { error: 'Enter SOL for fees per address' }
    }
  } catch {
    return { error: 'Enter a valid amount' }
  }
  const windowMinutes = Number(form.windowMinutes)
  if (
    form.release === 'spread' &&
    (!Number.isSafeInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 50)
  ) {
    return { error: 'Spread deliveries over 1 to 50 minutes' }
  }
  const slippage = Number(form.slippagePercent)
  if (!Number.isFinite(slippage) || slippage < 0 || slippage > 5) {
    return { error: 'Use a slippage of 0% to 5%' }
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
export function spreadEstimateLabel(form: TaskFundingForm): string | null {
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
  return `About ${minutes} min for ${legCount} task address${legCount === 1 ? '' : 'es'}`
}

export function formatTaskAmount(raw: string, decimals: number, symbol: string): string {
  return `${formatBaseUnitDecimalAmount(raw, decimals)} ${symbol}`
}

export function formatLatency(milliseconds: number | null): string {
  if (milliseconds === null) return '—'
  return milliseconds < 60_000
    ? `${Math.round(milliseconds / 1_000)} s`
    : `${Math.floor(milliseconds / 60_000)} min ${Math.round((milliseconds % 60_000) / 1_000)} s`
}

export function deliveryLabel(delivery: TaskDelivery, now: number): string {
  switch (delivery.state) {
    case 'planned':
      if (delivery.releaseAt === 0) return 'Awaiting approval'
      if (delivery.releaseAt > now) return 'Scheduled'
      return delivery.attempts.length > 0 ? 'Retrying' : 'Sending'
    case 'submitted':
      return 'In transit'
    case 'arrived':
      return 'Arrived'
    case 'refunded':
      return 'Stayed in Shield'
    case 'cancelled':
      return 'Cancelled · stayed in Shield'
  }
}

const BLOCK_LABELS = Object.freeze({
  'token-account-locked': 'Token account locked',
  'unswappable-token': 'Token cannot be swapped back',
  dust: 'Balance below the deposit minimum',
  'refunded-repeatedly': 'Deposit refunded repeatedly'
})

export function unwindLabel(leg: TaskFundingLeg): string {
  if (leg.pending) {
    return {
      'work-swap': 'Swapping',
      trade: 'Trading',
      'swap-back': 'Swapping back',
      close: 'Closing token accounts',
      sweep: 'Returning to Shield',
      approve: 'Approving token'
    }[leg.pending.kind]
  }
  switch (leg.unwind.state) {
    case 'idle':
      return leg.worked ? 'Swapped' : leg.work ? 'Swap queued' : ''
    case 'active':
      return 'Preparing'
    case 'depositing':
      return 'Returning to Shield'
    case 'swept':
      return 'Back in Shield · retiring'
    case 'retired':
      return 'Retired'
    case 'blocked':
      return BLOCK_LABELS[leg.unwind.blockedReason ?? 'dust']
  }
}

export function loopStageLabel(loop: TaskFundingLoop): string {
  switch (loop.stage) {
    case 'review':
      return 'Waiting for approval'
    case 'funding': {
      if (loop.endRequestedAt !== undefined) return 'Ending · returns once nothing is in flight'
      if (loop.pause) return 'Paused · a step ran late'
      const deliveries = loop.legs.flatMap(leg => leg.deliveries)
      if (!deliveries.every(isTerminalDelivery)) return 'Funding arriving'
      return deliveries.every(delivery => delivery.state === 'arrived') ? 'Funded' : 'Partly funded'
    }
    case 'unwinding':
      return 'Returning to Shield'
    case 'closed':
      return 'Returned to Shield'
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
