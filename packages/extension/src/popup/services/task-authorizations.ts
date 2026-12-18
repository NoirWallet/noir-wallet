import {
  parseTaskAuthorizationList,
  type TaskAuthorizationList
} from '@/core/accounts/task-authorization-list'
import type { Translator } from '@/i18n/translator'
import { getResponseErrorMessage } from '@/lib/errors'

// One name per scene on every task screen: approvals, task addresses and settings.
const TASK_SCENE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  meme: 'Meme',
  gacha: 'Gacha'
})

export function taskSceneLabel(scene: string, t: Translator): string {
  if (scene === 'generic') return t('settings.taskFunding')
  if (scene === 'perpetual') return t('tasks.perpetuals')
  return TASK_SCENE_LABELS[scene] ?? scene
}

export function taskAddressCount(count: number, t: Translator): string {
  return t(count === 1 ? 'tasks.addressCountOne' : 'tasks.addressCount', { count })
}

/** The line under the title of a request about a task: which one, and its addresses. */
export function taskRequestLine(
  task: Readonly<{ taskSequence: number; scene: string; legs: readonly unknown[] }>,
  chain: 'BSC' | 'Solana',
  t: Translator
): string {
  return t('tasks.request', {
    number: task.taskSequence,
    scene: taskSceneLabel(task.scene, t),
    addresses: taskAddressCount(task.legs.length, t),
    chain
  })
}

/** The time of day, as the user's locale writes it. */
export function formatTimeOfDay(at: number, locale?: string): string {
  return new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

/** Whole minutes rounded down, so the page never shows more time than remains. */
export function formatTimeLeft(milliseconds: number, t: Translator): string {
  if (milliseconds < 60_000) return t('tasks.lessThanMinute')
  const minutes = Math.floor(milliseconds / 60_000)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return t('send.minutes', { value: minutes })
  const text = t('tasks.hoursShort', { hours })
  return rest === 0 ? text : `${text} ${t('send.minutes', { value: rest })}`
}

/** The confirm shown before a site loses its permission to trade with a task. */
export function revokeTaskConfirm(taskSequence: number, t: Translator) {
  return {
    title: t('tasks.revokeTitle', { number: taskSequence }),
    message: t('tasks.revokeMessage'),
    confirmText: t('tasks.revoke')
  } as const
}

export async function loadTaskAuthorizations(): Promise<TaskAuthorizationList> {
  const response: unknown = await chrome.runtime.sendMessage({ type: 'GET_TASK_AUTHORIZATIONS' })
  if (typeof response !== 'object' || response === null || !('list' in response)) {
    throw new Error(getResponseErrorMessage(response) ?? 'Unable to load task authorizations')
  }
  return parseTaskAuthorizationList(response.list)
}

/** Whether the active account has had a task, which decides whether task settings show. */
export async function loadHasTasks(): Promise<boolean> {
  const response: unknown = await chrome.runtime.sendMessage({ type: 'HAS_TASKS' })
  if (
    typeof response !== 'object' ||
    response === null ||
    !('hasTasks' in response) ||
    typeof response.hasTasks !== 'boolean'
  ) {
    throw new Error(getResponseErrorMessage(response) ?? 'Unable to load tasks')
  }
  return response.hasTasks
}

export async function revokeTaskAuthorization(
  accountKey: string,
  taskSequence: number,
  t: Translator
): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'REVOKE_TASK_AUTHORIZATION',
    accountKey,
    taskSequence
  })
  if (
    typeof response !== 'object' ||
    response === null ||
    !('success' in response) ||
    response.success !== true
  ) {
    throw new Error(getResponseErrorMessage(response) ?? t('tasks.revokeFailed'))
  }
}
