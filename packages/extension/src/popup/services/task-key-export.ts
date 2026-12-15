// What the key export window reads from the Background, and the file it saves.

import { MIN_TASK_KEYS_PASSWORD_LENGTH } from '@noir-wallet/bsc-trade'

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
export function filePasswordProblem(password: string, again: string): string | null {
  if (password.length < MIN_TASK_KEYS_PASSWORD_LENGTH) {
    return `Use at least ${MIN_TASK_KEYS_PASSWORD_LENGTH} characters.`
  }
  return password === again ? null : 'The passwords do not match.'
}

export function taskKeyFileName(taskSequence: number): string {
  return `noir-task-${taskSequence}-keys.json`
}

/** The key file in the Background's answer to the window. */
export function readTaskKeyFile(answer: unknown): string {
  if (!isRecord(answer) || typeof answer.file !== 'string' || answer.file === '') {
    throw new Error('Noir Wallet could not finish the request.')
  }
  return answer.file
}
