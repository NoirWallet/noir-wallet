import type { Dayjs } from 'dayjs'
import { withTimeout } from '@/lib/async-utils'
import { getUtcDayStartTimestamp } from '@/lib/zcash-birthday'

/** Later than any block, so the lookup answers with the latest one. */
const LATEST_BLOCK_TIMESTAMP = 0xffffffff
const LATEST_BLOCK_TIMEOUT_MS = 10_000

export type ImportZcashHistorySelection =
  | Readonly<{ mode: 'new' }>
  | Readonly<{ mode: 'restore'; method: 'height' }>
  | Readonly<{ mode: 'restore'; method: 'date'; date: string }>

export function getImportZcashHistoryDefaults(
  birthdayHeight: number | undefined,
  selection: ImportZcashHistorySelection | null
): Readonly<{
  historyMode: 'new' | 'restore'
  restoreMethod: 'date' | 'height'
  syncDate: string | null
  syncHeight: string
}> {
  return Object.freeze({
    historyMode: selection?.mode ?? (birthdayHeight === undefined ? 'new' : 'restore'),
    restoreMethod:
      selection?.mode === 'restore'
        ? selection.method
        : birthdayHeight === undefined
          ? 'date'
          : 'height',
    syncDate: selection?.mode === 'restore' && selection.method === 'date' ? selection.date : null,
    syncHeight: birthdayHeight === undefined ? '' : String(birthdayHeight)
  })
}

export function parseZcashHistoryRecoveryHeight(
  value: string,
  recoveryFloor: number
): Readonly<{ error: null; height: number } | { error: 'format' | 'range'; height: null }> {
  const normalized = value.replace(/,/g, '').trim()
  if (!/^\d+$/.test(normalized)) return { error: 'format', height: null }
  const height = Number(normalized)
  if (!Number.isSafeInteger(height) || height < recoveryFloor)
    return { error: 'range', height: null }
  return { error: null, height }
}

/**
 * A birthday past the chain tip skips every block up to it, so existing funds never appear.
 * Resolves to null when the height exists, or when the network cannot answer.
 */
export async function findLatestHeightIfBeyondTip(
  height: number,
  getBlockByTime: (timestamp: number) => Promise<number>,
  timeoutMs = LATEST_BLOCK_TIMEOUT_MS
): Promise<number | null> {
  try {
    const latest = await withTimeout(getBlockByTime(LATEST_BLOCK_TIMESTAMP), timeoutMs)
    return Number.isSafeInteger(latest) && latest > 0 && height > latest ? latest : null
  } catch {
    return null
  }
}

export async function resolveZcashHistoryRecoveryDate(
  date: Dayjs,
  recoveryFloor: number,
  getBlockByTime: (timestamp: number) => Promise<number>
): Promise<number> {
  const height = await getBlockByTime(getUtcDayStartTimestamp(date))
  if (!Number.isSafeInteger(height) || height <= 0) {
    throw new Error('The Zcash network returned an invalid block height. Please try again.')
  }
  return Math.max(recoveryFloor, height)
}
