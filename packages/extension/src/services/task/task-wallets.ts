// What the wallet shows the user about money that sits in one-time task addresses: which task holds
// it, what each task address holds right now, and how much has already gone back to Shield.

import type { TaskPeaTask } from '@/core/accounts/task-pea'
import { taskPeaNativeSpend } from '@/core/accounts/task-pea-authorization'
import {
  estimateFundingEnd,
  isTerminalDelivery,
  principalInShield,
  taskFundingFamily,
  type TaskFundingLeg,
  type TaskFundingLoop,
  type TaskUnwindBlockReason
} from './task-funding-model'
import type { TaskTokenInfo } from './jupiter-tokens'

export type TaskWalletLegState = 'funding' | 'active' | 'busy' | 'returning' | 'retired' | 'blocked'

/**
 * Where a task stands, and so what the user may do with it:
 * - created: no approved funding yet. Fund.
 * - funding: some funding is still to leave Shield or land. End and return.
 * - ready: every funding arrived or stayed in Shield. Trade, or end and return.
 * - paused: a scheduled step ran late. End and return, or continue.
 * - ending: the user ended it; the return starts once nothing is in flight.
 * - returning: the task addresses are going back to Shield.
 * - blocked: a task address's return stopped. Retry that address.
 * - done: every task address is back in Shield and retired.
 */
export type TaskStatus =
  | 'created'
  | 'funding'
  | 'ready'
  | 'paused'
  | 'ending'
  | 'returning'
  | 'blocked'
  | 'done'

/** Whether the user may end the task now; the wallet waits for what is in flight to land. */
export function canEndTask(loop: TaskFundingLoop | null): boolean {
  const status = taskStatus(loop)
  return status === 'funding' || status === 'ready' || status === 'paused'
}

export function taskStatus(loop: TaskFundingLoop | null): TaskStatus {
  if (!loop || loop.stage === 'review') return 'created'
  if (loop.stage === 'closed') return 'done'
  if (loop.stage === 'unwinding') {
    return loop.legs.some(leg => leg.unwind.state === 'blocked') ? 'blocked' : 'returning'
  }
  if (loop.endRequestedAt !== undefined) return 'ending'
  if (loop.pause) return 'paused'
  return loop.legs.every(leg => leg.deliveries.every(isTerminalDelivery)) ? 'ready' : 'funding'
}

export interface TaskWalletToken {
  readonly mint: string
  readonly amountRaw: string
  readonly decimals: number
  readonly symbol: string | null
  readonly usdPrice: string | null
}

export interface TaskWalletLeg {
  readonly legIndex: number
  readonly address: string
  readonly state: TaskWalletLegState
  // null when the chain was not read: the leg is retired, unfunded, or the read failed.
  readonly lamports: string | null
  readonly tokens: readonly TaskWalletToken[]
  // SOL that has left this task address for Shield but is not credited there yet.
  readonly toShieldRaw: string
  // When this task address begins its return to Shield, while that is still ahead.
  readonly returnAfter: number | null
  // Why the return stopped, while this task address needs attention.
  readonly blockedReason?: TaskUnwindBlockReason
}

export interface TaskWalletTask {
  readonly loopId: string
  readonly taskSequence: number
  readonly scene: string | null
  // The site that was authorized to trade with this task, if any.
  readonly origin: string | null
  readonly stage: 'funding' | 'unwinding' | 'closed'
  readonly status: TaskStatus
  // While paused: when the wallet paused the task, and when the step that ran late was due.
  readonly pause?: Readonly<{ since: number; missedAt: number }>
  // When the wallet found the task on chain from its recovery phrase, as one made elsewhere.
  readonly recoveredAt?: number
  readonly createdAt: number
  readonly closedAt: number | null
  // The site's permission to trade with the task, live or ended: how much native coin, or bnbZEC
  // under `pay`, it lets the site spend, and how much of that is spent. Null when the task has none.
  readonly permission: Readonly<{
    expiresAt: number
    limitRaw: string
    spentRaw: string
    pay?: 'zec'
  }> | null
  // While Shield is funding the task: the total the user approved, how much of it is still in
  // Shield, and about when the last of it lands; null while the task is paused.
  readonly funding: Readonly<{
    totalRaw: string
    inShieldRaw: string
    endsAt: number | null
  }> | null
  readonly fundedRaw: string
  readonly returnedRaw: string
  readonly toShieldRaw: string
  readonly principalSymbol: string
  readonly principalDecimals: number
  // A task Shield funds from another coin, such as ZEC for a BSC task: the funding amounts,
  // fundedRaw and returnedRaw are in this coin.
  readonly shieldCoin?: Readonly<{ symbol: string; decimals: number }>
  // The chain the task addresses live on, and its native coin, in which returns are counted.
  readonly chain: 'solana' | 'bsc'
  readonly nativeSymbol: string
  readonly nativeDecimals: number
  readonly canReturn: boolean
  readonly notice?: string
  readonly legs: readonly TaskWalletLeg[]
}

export interface TaskWalletsOverview {
  // Names the account the tasks are from, so a revoke cannot land on another account's task.
  readonly accountKey: string
  readonly solUsdPrice: string | null
  readonly tasks: readonly TaskWalletTask[]
}

export interface TaskLegHoldings {
  readonly lamports: string
  readonly tokens: readonly Readonly<{ mint: string; amountRaw: string; decimals: number }>[]
}

// Closed tasks stay listed for a week so the user can see where the money went.
export const TASK_WALLETS_CLOSED_RETENTION_MS = 7 * 24 * 60 * 60_000

export function isTaskWalletsLoop(loop: TaskFundingLoop, now: number): boolean {
  if (loop.stage === 'funding' || loop.stage === 'unwinding') return true
  return (
    loop.stage === 'closed' &&
    loop.closedAt !== undefined &&
    now - loop.closedAt < TASK_WALLETS_CLOSED_RETENTION_MS
  )
}

/**
 * Legs whose chain balance is worth reading: funded at some point, which a task found on chain
 * was before this device knew of it, and not yet retired.
 */
export function shouldReadTaskLeg(loop: TaskFundingLoop, leg: TaskFundingLeg): boolean {
  if (loop.stage === 'closed' || leg.unwind.state === 'retired') return false
  return (
    loop.recoveredAt !== undefined || leg.deliveries.some(delivery => delivery.state !== 'planned')
  )
}

function legState(leg: TaskFundingLeg): TaskWalletLegState {
  if (leg.unwind.state === 'retired') return 'retired'
  if (leg.unwind.state === 'blocked') return 'blocked'
  if (leg.unwind.state !== 'idle') return 'returning'
  if (!leg.deliveries.every(isTerminalDelivery)) return 'funding'
  return leg.pending ? 'busy' : 'active'
}

/** SOL that has left the task address for Shield but is not credited there yet. */
export function toShieldRaw(leg: TaskFundingLeg, holdings: TaskLegHoldings | null): string {
  if (leg.unwind.state === 'depositing') return leg.unwind.deposits.at(-1)?.amountRaw ?? '0'
  // A sweep that landed but is not yet recorded has already emptied the task address.
  if (leg.pending?.kind === 'sweep' && holdings?.lamports === '0') {
    return leg.pending.amountRaw ?? '0'
  }
  return '0'
}

/**
 * Until when an active leg holds its return back: its staggered start, or a step kept apart from
 * the other task addresses' on chain. A time already past means it no longer waits.
 */
export function returnAfter(leg: TaskFundingLeg): number | null {
  return leg.unwind.state === 'active' && leg.unwindAfter !== undefined && !leg.pending
    ? leg.unwindAfter
    : null
}

function nativeCoin(
  loop: TaskFundingLoop
): Pick<TaskWalletTask, 'chain' | 'nativeSymbol' | 'nativeDecimals'> {
  // BSC legs hold only BNB, which is their principal.
  return taskFundingFamily(loop) === 'evm'
    ? { chain: 'bsc', nativeSymbol: loop.principal.symbol, nativeDecimals: loop.principal.decimals }
    : { chain: 'solana', nativeSymbol: 'SOL', nativeDecimals: 9 }
}

function sum(values: readonly string[]): string {
  return values.reduce((total, value) => total + BigInt(value), 0n).toString()
}

function fundingProgress(loop: TaskFundingLoop, now: number): TaskWalletTask['funding'] {
  const status = taskStatus(loop)
  const endsAt = estimateFundingEnd(loop, now)
  if ((status !== 'funding' && status !== 'paused') || endsAt === null) return null
  const principals = loop.legs.flatMap(leg =>
    leg.deliveries.filter(delivery => delivery.kind === 'principal')
  )
  const inShield = loop.legs.flatMap(leg => principalInShield(leg) ?? [])
  return Object.freeze({
    totalRaw: sum(principals.map(delivery => delivery.amountRaw)),
    inShieldRaw: sum(inShield.map(delivery => delivery.amountRaw)),
    endsAt: status === 'paused' ? null : endsAt
  })
}

export function buildTaskWalletTask(
  input: Readonly<{
    loop: TaskFundingLoop
    task: TaskPeaTask | undefined
    holdings: ReadonlyMap<number, TaskLegHoldings | null>
    tokenInfo: ReadonlyMap<string, TaskTokenInfo>
    now: number
    notice?: string
  }>
): TaskWalletTask {
  const { loop, task } = input
  const authorization = task?.authorization
  if (loop.stage === 'review') throw new Error('A task under review holds no funds')
  const funded = loop.legs.flatMap(leg =>
    leg.deliveries.flatMap(delivery =>
      delivery.kind === 'principal'
        ? delivery.attempts.flatMap(attempt =>
            attempt.outcome === 'arrived' && attempt.receivedRaw
              ? [loop.shieldAsset ? delivery.amountRaw : attempt.receivedRaw]
              : []
          )
        : []
    )
  )
  const returned = loop.legs.flatMap(leg =>
    leg.unwind.deposits.flatMap(deposit =>
      deposit.outcome === 'settled' && deposit.settledOutputRaw ? [deposit.settledOutputRaw] : []
    )
  )
  const inTransit = loop.legs.map(leg => toShieldRaw(leg, input.holdings.get(leg.legIndex) ?? null))
  return Object.freeze({
    loopId: loop.loopId,
    taskSequence: loop.taskSequence,
    scene: task?.scene ?? null,
    origin: authorization?.origin ?? null,
    stage: loop.stage,
    status: taskStatus(loop),
    ...(loop.pause ? { pause: Object.freeze({ ...loop.pause }) } : {}),
    ...(loop.recoveredAt !== undefined ? { recoveredAt: loop.recoveredAt } : {}),
    createdAt: loop.createdAt,
    closedAt: loop.closedAt ?? null,
    permission: authorization
      ? Object.freeze({
          expiresAt: authorization.expiresAt,
          ...taskPeaNativeSpend(authorization),
          ...(authorization.evm?.pay ? { pay: authorization.evm.pay } : {})
        })
      : null,
    funding: fundingProgress(loop, input.now),
    fundedRaw: sum(funded),
    returnedRaw: sum(returned),
    toShieldRaw: sum(inTransit),
    principalSymbol: loop.principal.symbol,
    principalDecimals: loop.principal.decimals,
    ...(loop.shieldAsset
      ? {
          shieldCoin: Object.freeze({
            symbol: loop.shieldAsset.symbol,
            decimals: loop.shieldAsset.decimals
          })
        }
      : {}),
    ...nativeCoin(loop),
    canReturn: canEndTask(loop),
    ...(input.notice ? { notice: input.notice } : {}),
    legs: Object.freeze(
      loop.legs.map(leg => {
        const holdings = input.holdings.get(leg.legIndex) ?? null
        return Object.freeze({
          legIndex: leg.legIndex,
          address: leg.address,
          state: legState(leg),
          lamports: holdings?.lamports ?? (leg.unwind.state === 'retired' ? '0' : null),
          toShieldRaw: inTransit[loop.legs.indexOf(leg)]!,
          returnAfter: returnAfter(leg),
          ...(leg.unwind.state === 'blocked'
            ? { blockedReason: leg.unwind.blockedReason ?? 'dust' }
            : {}),
          tokens: Object.freeze(
            (holdings?.tokens ?? [])
              .filter(token => BigInt(token.amountRaw) > 0n)
              .map(token => {
                const info = input.tokenInfo.get(token.mint)
                return Object.freeze({
                  ...token,
                  symbol: info?.symbol ?? null,
                  usdPrice: info?.usdPrice ?? null
                })
              })
          )
        })
      })
    )
  })
}

function usdOf(raw: string, decimals: number, price: string): number {
  return (Number(raw) / 10 ** decimals) * Number(price)
}

/**
 * The USD value still sitting in task addresses. Partial when a balance could not be read or a
 * token has no price; those holdings are left out of the number rather than guessed.
 */
export function taskWalletsUsd(
  overview: Pick<TaskWalletsOverview, 'solUsdPrice' | 'tasks'>,
  // BNB's USD price, from the wallet's own price feed; the overview only carries SOL's.
  prices: Readonly<{ bnbUsd?: string | null }> = {}
): {
  readonly usd: number
  readonly partial: boolean
  readonly holding: boolean
} {
  let usd = 0
  let partial = false
  let holding = false
  for (const task of overview.tasks) {
    if (task.stage === 'closed') continue
    const nativePrice = task.chain === 'solana' ? overview.solUsdPrice : (prices.bnbUsd ?? null)
    for (const leg of task.legs) {
      if (leg.state === 'retired') continue
      // Money on its way to Shield is still the user's until Shield credits it.
      if (leg.toShieldRaw !== '0') {
        holding = true
        if (nativePrice === null) partial = true
        else usd += usdOf(leg.toShieldRaw, task.nativeDecimals, nativePrice)
      }
      if (leg.lamports === null) {
        // A leg still waiting for its funding holds nothing yet; any other unread leg might.
        if (leg.state !== 'funding') partial = true
        continue
      }
      if (BigInt(leg.lamports) > 0n) {
        holding = true
        if (nativePrice === null) partial = true
        else usd += usdOf(leg.lamports, task.nativeDecimals, nativePrice)
      }
      for (const token of leg.tokens) {
        holding = true
        if (token.usdPrice === null) partial = true
        else usd += usdOf(token.amountRaw, token.decimals, token.usdPrice)
      }
    }
  }
  return { usd, partial, holding }
}
