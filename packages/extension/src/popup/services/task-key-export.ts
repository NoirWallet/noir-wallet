// What the key export window reads from the Background, and the file it saves.

import { MIN_TASK_KEYS_PASSWORD_LENGTH } from '@noir-wallet/bsc-trade'
import { english, type Translator } from '@/i18n/translator'

export interface TaskKeyExportView {
  readonly taskSequence: number
  readonly scene: string
  readonly legs: readonly Readonly<{ legIndex: number; address: string }>[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The Background builds this from the stored task; anything malformed blocks the window.
export function readTaskKeyExportView(data: unknown): TaskKeyExportView | null {
  if (
    !isRecord(data) ||
    !Number.isSafeInteger(data.taskSequence) ||
    typeof data.scene !== 'string' ||
    !Array.isArray(data.legs) ||
    data.legs.length === 0 ||
    !data.legs.every(
      leg =>
        isRecord(leg) &&
        Number.isSafeInteger(leg.legIndex) &&
        typeof leg.address === 'string' &&
        /^0x[0-9a-fA-F]{40}$/.test(leg.address)
    )
  ) {
    return null
  }
  return {
    taskSequence: data.taskSequence as number,
    scene: data.scene,
    legs: data.legs as TaskKeyExportView['legs']
  }
}

/** What is wrong with the file password as typed twice; null once the two can be used. */
export function filePasswordProblem(
  password: string,
  again: string,
  t: Translator = english
): string | null {
  if (password.length < MIN_TASK_KEYS_PASSWORD_LENGTH) {
    return t('tasks.tooShort', { count: MIN_TASK_KEYS_PASSWORD_LENGTH })
  }
  return password === again ? null : t('tasks.mismatch')
}

export function taskKeyFileName(taskSequence: number): string {
  return `noir-task-${taskSequence}-keys.json`
}

/** The key file in the Background's answer to the window. */
export function readTaskKeyFile(answer: unknown, t: Translator = english): string {
  if (!isRecord(answer) || typeof answer.file !== 'string' || answer.file === '') {
    throw new Error(t('tasks.requestFailed'))
  }
  return answer.file
}
