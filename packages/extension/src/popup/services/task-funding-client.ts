import { resolveBrowserLocale } from '@/i18n/locale'
import { createTranslator, type MessageKey } from '@/i18n/translator'
import { getResponseErrorMessage } from '@/lib/errors'
import type { TaskWalletsOverview } from '@/core/services/task-funding/task-wallets'
import {
  parseTaskFundingLoop,
  type TaskFundingFriction,
  type TaskFundingLatencySummary,
  type TaskFundingLoop
} from '@/core/services/task-funding'

export interface TaskFundingLoopView {
  readonly loop: TaskFundingLoop
  readonly latency: TaskFundingLatencySummary
  readonly friction: TaskFundingFriction | null
  readonly notice?: string
}

export interface TaskFundingReviewRequest {
  readonly legCount: number
  readonly principal: 'sol' | 'usdc' | 'bnb'
  readonly totalRaw: string
  readonly gasLamportsPerLeg?: string
  readonly release: Readonly<{ mode: 'immediate' | 'spread'; windowMs: number }>
  readonly slippageBps: number
  readonly drill?: boolean
}

function clientError(key: MessageKey): string {
  const t = createTranslator(resolveBrowserLocale(document.documentElement.lang))
  return t(key)
}

function parseView(value: unknown): TaskFundingLoopView {
  if (typeof value !== 'object' || value === null || !('loop' in value)) {
    throw new Error(clientError('tasks.invalidFundingResponse'))
  }
  const view = value as Record<string, unknown>
  return Object.freeze({
    loop: parseTaskFundingLoop(view.loop),
    latency: view.latency as TaskFundingLatencySummary,
    friction: (view.friction ?? null) as TaskFundingFriction | null,
    ...(typeof view.notice === 'string' ? { notice: view.notice } : {})
  })
}

async function send(message: Record<string, unknown>): Promise<unknown> {
  const response: unknown = await chrome.runtime.sendMessage(message)
  if (typeof response !== 'object' || response === null || !('result' in response)) {
    throw new Error(getResponseErrorMessage(response) ?? clientError('tasks.fundingFailed'))
  }
  return response.result
}

async function sendView(message: Record<string, unknown>): Promise<TaskFundingLoopView> {
  return parseView(await send(message))
}

async function sendList(message: Record<string, unknown>): Promise<readonly TaskFundingLoopView[]> {
  const result = await send(message)
  if (!Array.isArray(result)) throw new Error(clientError('tasks.invalidFundingResponse'))
  return Object.freeze(result.map(parseView))
}

export const taskFundingClient = Object.freeze({
  list: () => sendList({ type: 'TASK_FUNDING_LIST' }),
  // Advances every live loop before listing, so an open page keeps funding and sweeps moving.
  tick: () => sendList({ type: 'TASK_FUNDING_TICK' }),
  createReview: (request: TaskFundingReviewRequest) =>
    sendView({ type: 'TASK_FUNDING_CREATE_REVIEW', request }),
  approve: (loopId: string, reviewFingerprint: string) =>
    sendView({ type: 'TASK_FUNDING_APPROVE', loopId, reviewFingerprint }),
  discard: async (loopId: string) => {
    await send({ type: 'TASK_FUNDING_DISCARD', loopId })
  },
  startWork: (loopId: string, shareBps: number) =>
    sendView({ type: 'TASK_FUNDING_START_WORK', loopId, shareBps }),
  endTask: (loopId: string) => sendView({ type: 'TASK_FUNDING_END', loopId }),
  // The user confirmed it in this page, which is the wallet's own.
  continueTask: (loopId: string) => sendView({ type: 'TASK_FUNDING_CONTINUE', loopId }),
  retryLeg: (loopId: string, legIndex: number) =>
    sendView({ type: 'TASK_FUNDING_RETRY_LEG', loopId, legIndex }),
  wallets: async (): Promise<TaskWalletsOverview> => {
    const result = await send({ type: 'TASK_FUNDING_WALLETS' })
    if (
      typeof result !== 'object' ||
      result === null ||
      !Array.isArray((result as { tasks?: unknown }).tasks)
    ) {
      throw new Error(clientError('tasks.invalidAddressesResponse'))
    }
    return result as TaskWalletsOverview
  }
})
