import {
  taskWalletsUsd,
  type TaskWalletLeg,
  type TaskWalletLegState,
  type TaskWalletTask,
  type TaskWalletsOverview
} from '@/core/services/task-funding/task-wallets'
import type { TaskUnwindBlockReason } from '@/core/services/task-funding/task-funding-model'
import { workbenchOriginFor } from '@/core/dapp/first-party-policy'
import { english, type MessageKey, type Translator } from '@/i18n/translator'
import {
  formatBaseUnitDecimalAmount,
  formatFiatAmount,
  formatTokenQuantity
} from '@/lib/number-format'
import type { HomeAssetDomainDisplay } from './home-asset-breakdown'
import { formatTimeOfDay, taskAddressCount, taskSceneLabel } from './task-authorizations'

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
  t: Translator = english
): TaskWalletsSummary | null {
  if (!overview) return null
  const liveTasks = overview.tasks.filter(task => task.stage !== 'closed').length
  if (liveTasks === 0) return null
  const tasks = overview.tasks
    .filter(task => task.stage !== 'closed')
    .sort((left, right) => right.createdAt - left.createdAt)
    .map(task => ({
      loopId: task.loopId,
      title: taskWalletTaskTitle(task, t),
      status: taskWalletTaskStatus(task, t),
      workbenchUrl: taskWorkbenchUrl(task),
      ...taskWalletsUsd({ ...overview, tasks: [task] }, prices)
    }))
  return { liveTasks, ...taskWalletsUsd(overview, prices), tasks }
}

/** A task's batch page on the workbench, which shows BSC tasks only. */
export function taskWorkbenchUrl(
  task: Pick<TaskWalletTask, 'chain' | 'origin' | 'taskSequence'>
): string | null {
  if (task.chain !== 'bsc') return null
  const origin = workbenchOriginFor(task.origin)
  return origin ? `${origin}/#/wallets/${task.taskSequence}` : null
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
  if (!summary?.holding) return display
  if (display.totals.all === null) {
    // A priced task can supply the only known subtotal when other holdings have no quotes.
    if (!display.partial.all || summary.usd <= 0) return display
    return { ...display, totals: { ...display.totals, all: summary.usd.toString() } }
  }
  const base = Number(display.totals.all)
  if (!Number.isFinite(base)) return display
  return {
    ...display,
    totals: { ...display.totals, all: (base + summary.usd).toFixed(2) },
    partial: { ...display.partial, all: display.partial.all || summary.partial }
  }
}

export const TASK_WALLET_LEG_LABELS: Readonly<Record<TaskWalletLegState, MessageKey>> = {
  funding: 'tasks.fundsOnWay',
  active: 'tasks.holding',
  busy: 'tasks.inFlight',
  returning: 'tasks.returning',
  retired: 'tasks.retiredEmpty',
  blocked: 'tasks.attention'
}

// What stopped a task address's return, and what to do about it.
const BLOCKED_REASONS: Readonly<Record<TaskUnwindBlockReason, MessageKey>> = {
  'token-account-locked': 'tasks.accountCloseFailed',
  'unswappable-token': 'tasks.saleFailed',
  dust: 'tasks.dust',
  'refunded-repeatedly': 'tasks.refunds'
}

export function taskWalletBlockedReason(
  leg: Pick<TaskWalletLeg, 'blockedReason'>,
  t: Translator = english
): string | null {
  return leg.blockedReason ? t(BLOCKED_REASONS[leg.blockedReason]) : null
}

export function taskWalletTaskTitle(task: TaskWalletTask, t: Translator = english): string {
  const scene = task.scene ? taskSceneLabel(task.scene, t) : null
  const title = t('tasks.task', { number: task.taskSequence })
  return scene ? `${scene} · ${title}` : title
}

export function taskWalletTaskStatus(task: TaskWalletTask, t: Translator = english): string {
  if (task.stage === 'closed') return t('tasks.returned')
  if (task.stage === 'unwinding') return t('tasks.returning')
  if (task.status === 'paused') return t('tasks.paused')
  if (task.status === 'ending') return t('tasks.ending')
  if (task.legs.some(leg => leg.state === 'funding')) return t('tasks.fundingFromShield')
  return t('tasks.active')
}

/**
 * Where a task came from. Task Funding rounds start in the wallet; other scenes are started by a
 * connected site, whose name the wallet forgets once the task closes and its grant is dropped.
 */
export function taskWalletOriginLabel(task: TaskWalletTask, t: Translator = english): string {
  if (task.origin) {
    try {
      return t('tasks.fromSite', { site: new URL(task.origin).host })
    } catch {
      return t('tasks.fromSite', { site: task.origin })
    }
  }
  return task.scene === 'generic' || task.scene === null
    ? t('tasks.startedInWallet')
    : t('tasks.startedBySite')
}

// How much of a whole is left, such as "0.012 of 0.02 BNB".
function leftText(
  leftRaw: string,
  totalRaw: string,
  decimals: number,
  symbol: string,
  t: Translator
): string {
  const amount = (raw: string) => formatTokenQuantity(formatBaseUnitDecimalAmount(raw, decimals))
  return `${t('tasks.ofTotal', { amount: amount(leftRaw), total: amount(totalRaw) })} ${symbol}`
}

/**
 * What a site's permission to trade with the task still lets it spend; null once the permission
 * has ended, and without one.
 */
export function taskWalletPermissionLeft(
  task: Pick<TaskWalletTask, 'permission' | 'nativeDecimals' | 'nativeSymbol'>,
  now: number,
  t: Translator = english
): string | null {
  const { permission } = task
  if (!permission || permission.expiresAt <= now) return null
  const left = BigInt(permission.limitRaw) - BigInt(permission.spentRaw)
  // bnbZEC has as many decimals as BNB.
  const symbol = permission.pay === 'zec' ? 'ZEC' : task.nativeSymbol
  return leftText(left.toString(), permission.limitRaw, task.nativeDecimals, symbol, t)
}

/**
 * How much of a task's approved funding is still to leave Shield, and when the last of it should
 * land; null when none is on its way.
 */
export function taskWalletFunding(
  task: Pick<TaskWalletTask, 'funding' | 'principalDecimals' | 'principalSymbol' | 'shieldCoin'>,
  t: Translator = english,
  locale?: string
): Readonly<{ left: string; end: string }> | null {
  const { funding } = task
  if (!funding) return null
  return {
    left: leftText(
      funding.inShieldRaw,
      funding.totalRaw,
      task.shieldCoin?.decimals ?? task.principalDecimals,
      task.shieldCoin?.symbol ?? task.principalSymbol,
      t
    ),
    end:
      funding.endsAt === null
        ? t('tasks.paused')
        : t('tasks.finishAt', { time: formatTimeOfDay(funding.endsAt, locale) })
  }
}

function minutesText(ms: number, t: Translator): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return t(minutes === 1 ? 'tasks.minute' : 'tasks.minutes', { minutes })
}

/** Why a paused task is paused; null for any other task. */
export function taskWalletPauseText(
  task: Pick<TaskWalletTask, 'status' | 'pause' | 'recoveredAt'>,
  t: Translator = english
): string | null {
  if (task.status !== 'paused') return null
  const choice = t('tasks.pauseChoice')
  if (task.recoveredAt !== undefined) {
    return `${t('tasks.recovered')} ${choice}`
  }
  const delay = task.pause ? `${minutesText(task.pause.since - task.pause.missedAt, t)} ` : ''
  return `${t('tasks.late', { delay })} ${choice}`
}

/** The confirm shown before a paused task continues: what continuing moves, if anything. */
export function continueTaskConfirm(
  task: Pick<TaskWalletTask, 'recoveredAt' | 'legs'>,
  t: Translator = english
) {
  const funding = task.legs.filter(leg => leg.state === 'funding').length
  const message =
    task.recoveredAt !== undefined
      ? t('tasks.continueRestored')
      : funding > 0
        ? t('tasks.continueFundingMessage', { addresses: taskAddressCount(funding, t) })
        : t('tasks.continueTrading')
  return { title: t('tasks.continueTitle'), message, confirmText: t('common.continue') } as const
}

/**
 * The confirm shown before a task's money goes back to Shield, wherever it is started. A task the
 * wallet found on chain sells no token, as the wallet cannot see which ones another device bought.
 */
export function returnToShieldConfirm(
  chain: 'bsc' | 'solana',
  wallets: number,
  recovered = false,
  t: Translator = english
) {
  const native = chain === 'bsc' ? 'BNB' : 'SOL'
  const sold = recovered
    ? t('tasks.returnRecovered')
    : chain === 'bsc'
      ? t('tasks.returnBnb')
      : t('tasks.returnSol')
  const timing =
    wallets > 1 ? ` ${t('tasks.returnTiming', { count: wallets, minutes: wallets * 3 })}` : ''
  return {
    title: t('tasks.returnTitle'),
    message: `${sold}${timing} ${t('tasks.returnWarning', { native })}`,
    confirmText: t('tasks.return')
  } as const
}
