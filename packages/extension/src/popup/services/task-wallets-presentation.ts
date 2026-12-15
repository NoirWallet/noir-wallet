import {
  taskWalletsUsd,
  type TaskWalletLeg,
  type TaskWalletLegState,
  type TaskWalletTask,
  type TaskWalletsOverview
} from '@/core/services/task-funding/task-wallets'
import type { TaskUnwindBlockReason } from '@/core/services/task-funding/task-funding-model'
import { workbenchOriginFor } from '@/core/dapp/first-party-policy'
import {
  formatBaseUnitDecimalAmount,
  formatFiatAmount,
  formatTokenQuantity
} from '@/lib/number-format'
import type { HomeAssetDomainDisplay } from './home-asset-breakdown'
import { formatTimeOfDay, taskSceneLabel } from './task-authorizations'

// The wallet's price feed keys BNB on BSC by this asset id.
export const BNB_PRICE_ASSET_ID = 'eip155:56/slip44:714'

export interface TaskWalletsSummaryTask {
  readonly loopId: string
  readonly title: string
  readonly status: string
  // Its page on the workbench; null when only the wallet can show it.
  readonly workbenchUrl: string | null
  readonly usd: number
  readonly partial: boolean
  readonly holding: boolean
}

export interface TaskWalletsSummary {
  readonly liveTasks: number
  readonly usd: number
  readonly partial: boolean
  readonly holding: boolean
  // Each live task, newest first, valued the same way as the total.
  readonly tasks: readonly TaskWalletsSummaryTask[]
}

export function summarizeTaskWallets(
  overview: TaskWalletsOverview | null,
  prices: Parameters<typeof taskWalletsUsd>[1] = {},
  development?: boolean
): TaskWalletsSummary | null {
  if (!overview) return null
  const liveTasks = overview.tasks.filter(task => task.stage !== 'closed').length
  if (liveTasks === 0) return null
  const tasks = overview.tasks
    .filter(task => task.stage !== 'closed')
    .sort((left, right) => right.createdAt - left.createdAt)
    .map(task => ({
      loopId: task.loopId,
      title: taskWalletTaskTitle(task),
      status: taskWalletTaskStatus(task),
      workbenchUrl: taskWorkbenchUrl(task, development),
      ...taskWalletsUsd({ ...overview, tasks: [task] }, prices)
    }))
  return { liveTasks, ...taskWalletsUsd(overview, prices), tasks }
}

/** A task's batch page on the workbench, which shows BSC tasks only. */
export function taskWorkbenchUrl(
  task: Pick<TaskWalletTask, 'chain' | 'origin' | 'taskSequence'>,
  development?: boolean
): string | null {
  if (task.chain !== 'bsc') return null
  return `${workbenchOriginFor(task.origin, development)}/#/wallets/${task.taskSequence}`
}

/**
 * Where Home's one row for every task goes: the only task's page, or the workbench's overview of
 * all of them.
 */
export function taskWalletsWorkbenchUrl(summary: TaskWalletsSummary): string | null {
  if (summary.tasks.length === 1) return summary.tasks[0]!.workbenchUrl
  const url = summary.tasks.find(task => task.workbenchUrl !== null)?.workbenchUrl
  return url ? `${new URL(url).origin}/#/` : null
}

/**
 * The dollar amount Home shows for task addresses, like any other balance: `showSign` adds the
 * currency symbol, not a plus sign. With nothing priced yet, "≥ $0.00" would mislead, so no amount.
 */
export function taskWalletsAmountText(
  value: Pick<TaskWalletsSummaryTask, 'usd' | 'partial'>,
  hidden: boolean
): string | null {
  if (hidden) return '••••'
  if (value.partial && value.usd === 0) return null
  return `${value.partial ? '≥ ' : ''}${formatFiatAmount(value.usd.toFixed(2), { showSign: true })}`
}

/**
 * Money in task addresses still belongs to the account, so it counts toward the Home total, but
 * toward no one balance: it has left Shield, and task addresses are not the Incognito account's.
 * When part of it cannot be valued, the total is marked partial instead of guessing.
 */
export function withTaskWalletsTotal(
  display: HomeAssetDomainDisplay,
  summary: TaskWalletsSummary | null
): HomeAssetDomainDisplay {
  if (!summary?.holding || display.totals.all === null) return display
  const base = Number(display.totals.all)
  if (!Number.isFinite(base)) return display
  return {
    ...display,
    totals: { ...display.totals, all: (base + summary.usd).toFixed(2) },
    partial: { ...display.partial, all: display.partial.all || summary.partial }
  }
}

export const TASK_WALLET_LEG_LABELS: Readonly<Record<TaskWalletLegState, string>> = {
  funding: 'Funds on the way',
  active: 'Holding',
  busy: 'Transaction in flight',
  returning: 'Returning to Shield',
  retired: 'Empty · retired',
  blocked: 'Needs attention'
}

// What stopped a task address's return, and what to do about it.
const BLOCKED_REASONS: Readonly<Record<TaskUnwindBlockReason, string>> = {
  'token-account-locked':
    'A token account could not be closed. Try again from Settings → Task Funding.',
  'unswappable-token':
    'A token here cannot be sold back. Try again later from Settings → Task Funding.',
  dust: 'What is left is below the Shield deposit minimum, so it stays on this task address.',
  'refunded-repeatedly':
    'Shield refunded the deposit several times; the money is back on this task address.'
}

export function taskWalletBlockedReason(leg: Pick<TaskWalletLeg, 'blockedReason'>): string | null {
  return leg.blockedReason ? BLOCKED_REASONS[leg.blockedReason] : null
}

export function taskWalletTaskTitle(task: TaskWalletTask): string {
  const scene = task.scene ? taskSceneLabel(task.scene) : null
  return scene ? `${scene} · Task #${task.taskSequence}` : `Task #${task.taskSequence}`
}

export function taskWalletTaskStatus(task: TaskWalletTask): string {
  if (task.stage === 'closed') return 'Returned to Shield'
  if (task.stage === 'unwinding') return 'Returning to Shield'
  if (task.status === 'paused') return 'Paused'
  if (task.status === 'ending') return 'Ending'
  if (task.legs.some(leg => leg.state === 'funding')) return 'Funding from Shield'
  return 'Active'
}

/**
 * Where a task came from. Task Funding rounds start in the wallet; other scenes are started by a
 * connected site, whose name the wallet forgets once the task closes and its grant is dropped.
 */
export function taskWalletOriginLabel(task: TaskWalletTask): string {
  if (task.origin) {
    try {
      return `From ${new URL(task.origin).host}`
    } catch {
      return `From ${task.origin}`
    }
  }
  return task.scene === 'generic' || task.scene === null
    ? 'Started in Noir Wallet'
    : 'Started by a connected site'
}

// How much of a whole is left, such as "0.012 of 0.02 BNB".
function leftText(leftRaw: string, totalRaw: string, decimals: number, symbol: string): string {
  const amount = (raw: string) => formatTokenQuantity(formatBaseUnitDecimalAmount(raw, decimals))
  return `${amount(leftRaw)} of ${amount(totalRaw)} ${symbol}`
}

/**
 * What a site's permission to trade with the task still lets it spend; null once the permission
 * has ended, and without one.
 */
export function taskWalletPermissionLeft(
  task: Pick<TaskWalletTask, 'permission' | 'nativeDecimals' | 'nativeSymbol'>,
  now: number
): string | null {
  const { permission } = task
  if (!permission || permission.expiresAt <= now) return null
  const left = BigInt(permission.limitRaw) - BigInt(permission.spentRaw)
  return leftText(left.toString(), permission.limitRaw, task.nativeDecimals, task.nativeSymbol)
}

/**
 * How much of a task's approved funding is still to leave Shield, and when the last of it should
 * land; null when none is on its way.
 */
export function taskWalletFunding(
  task: Pick<TaskWalletTask, 'funding' | 'principalDecimals' | 'principalSymbol'>
): Readonly<{ left: string; end: string }> | null {
  const { funding } = task
  if (!funding) return null
  return {
    left: leftText(
      funding.inShieldRaw,
      funding.totalRaw,
      task.principalDecimals,
      task.principalSymbol
    ),
    end:
      funding.endsAt === null ? 'Paused' : `Should finish about ${formatTimeOfDay(funding.endsAt)}`
  }
}

function minutesText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

/** Why a paused task is paused; null for any other task. */
export function taskWalletPauseText(
  task: Pick<TaskWalletTask, 'status' | 'pause' | 'recoveredAt'>
): string | null {
  if (task.status !== 'paused') return null
  const choice = 'Nothing moves until you continue it or return it to Shield.'
  if (task.recoveredAt !== undefined) {
    return `Noir Wallet restored this task from your recovery phrase. ${choice}`
  }
  const late = task.pause ? `${minutesText(task.pause.since - task.pause.missedAt)} ` : ''
  return `A scheduled step ran ${late}late, most likely while Noir Wallet was locked, so the task paused. ${choice}`
}

/** The confirm shown before a paused task continues: what continuing moves, if anything. */
export function continueTaskConfirm(task: Pick<TaskWalletTask, 'recoveredAt' | 'legs'>) {
  const funding = task.legs.filter(leg => leg.state === 'funding').length
  const message =
    task.recoveredAt !== undefined
      ? 'Continuing moves nothing. The task can trade again once you allow a site to trade with it.'
      : funding > 0
        ? `The funding still in Shield leaves for ${funding} task address${funding === 1 ? '' : 'es'} at new times from now, one address at a time, as you approved it. Keep Noir Wallet unlocked until it arrives.`
        : 'Continuing lets the task trade again. Nothing leaves Shield.'
  return { title: 'Continue this task?', message, confirmText: 'Continue' } as const
}

/**
 * The confirm shown before a task's money goes back to Shield, wherever it is started. A task the
 * wallet found on chain sells no token, as the wallet cannot see which ones another device bought.
 */
export function returnToShieldConfirm(chain: 'bsc' | 'solana', wallets: number, recovered = false) {
  const native = chain === 'bsc' ? 'BNB' : 'SOL'
  const sold = recovered
    ? 'Noir Wallet cannot see which tokens another device bought with this task, so it sells none here: any token stays on its address after it retires. To sell them first, return the batch from the Noir workbench and name them. All BNB goes to Shield.'
    : chain === 'bsc'
      ? 'Every token is sold back to BNB at the market price, and all BNB goes to Shield.'
      : 'Every token is sold back to SOL at the market price, token accounts close, and all SOL goes to Shield.'
  const timing =
    wallets > 1
      ? ` The ${wallets} task addresses return one at a time. Each waits 1.5 to 3 minutes after the one before lands, so this takes about ${wallets * 3} minutes and can take longer.`
      : ''
  return {
    title: 'Return to Shield?',
    message: `${sold}${timing} Keep Noir Wallet unlocked until it finishes. Each task address is then retired and cannot trade again; this cannot be undone. Fees are paid from the ${native} on each task address.`,
    confirmText: 'Return to Shield'
  } as const
}
