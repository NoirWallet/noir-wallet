import {
  parseTaskAuthorizationList,
  type TaskAuthorizationList
} from '@/core/accounts/task-authorization-list'
import { getResponseErrorMessage } from '@/lib/errors'

// One name per scene on every task screen: approvals, task addresses and settings.
const TASK_SCENE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  generic: 'Task Funding',
  meme: 'Meme',
  gacha: 'Gacha',
  perpetual: 'Perpetuals'
})

export function taskSceneLabel(scene: string): string {
  return TASK_SCENE_LABELS[scene] ?? scene
}

/** The line under the title of a request about a task: which one, and its addresses. */
export function taskRequestLine(
  task: Readonly<{ taskSequence: number; scene: string; legs: readonly unknown[] }>,
  chain: 'BSC' | 'Solana'
): string {
  const count = task.legs.length
  return `Task #${task.taskSequence} · ${taskSceneLabel(task.scene)} · ${count} task address${count === 1 ? '' : 'es'} on ${chain}`
}

/** The time of day, as the user's locale writes it. */
export function formatTimeOfDay(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Whole minutes rounded down, so the page never shows more time than remains. */
export function formatTimeLeft(milliseconds: number): string {
  if (milliseconds < 60_000) return 'Less than 1 min'
  const minutes = Math.floor(milliseconds / 60_000)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${minutes} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** The confirm shown before a site loses its permission to trade with a task. */
export function revokeTaskConfirm(taskSequence: number) {
  return {
    title: `Revoke task #${taskSequence}?`,
    message:
      'The site can no longer trade with these task addresses, starting now. Nothing moves: any money stays in its task addresses until you return it to Shield from Tasks on Home.',
    confirmText: 'Revoke'
  } as const
}

export async function loadTaskAuthorizations(): Promise<TaskAuthorizationList> {
  const response: unknown = await chrome.runtime.sendMessage({ type: 'GET_TASK_AUTHORIZATIONS' })
  if (typeof response !== 'object' || response === null || !('list' in response)) {
    throw new Error(getResponseErrorMessage(response) ?? 'Unable to load task authorizations')
  }
  return parseTaskAuthorizationList(response.list)
}

export async function revokeTaskAuthorization(
  accountKey: string,
  taskSequence: number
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
    throw new Error(getResponseErrorMessage(response) ?? 'Unable to revoke task authorization')
  }
}
