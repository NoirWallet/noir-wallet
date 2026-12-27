import dayjs from '@/lib/dayjs'
import { getBirthdayDateFromBlockTimestamp, getUtcDayStartTimestamp } from '@/lib/zcash-birthday'
import type { Dayjs } from 'dayjs'
import { isValidZcashBirthdayHeight, parseZcashBirthdayHeightInput } from './birthday-height'

export type ZcashHistoryMode = 'new' | 'restore'
export type ZcashRestoreMethod = 'date' | 'height'

export type ZcashHistorySelection =
  | Readonly<{ mode: 'new'; height?: never }>
  | Readonly<{ mode: 'restore'; height: number; date?: string }>

type ZcashHistoryDefaults = Readonly<{
  historyMode: ZcashHistoryMode
  restoreMethod: ZcashRestoreMethod
  syncDate: string | null
  syncHeight: string
}>

export function getImportZcashHistoryDefaults(
  selection: ZcashHistorySelection | null
): ZcashHistoryDefaults {
  const date = selection?.mode === 'restore' ? selection.date : undefined
  return {
    historyMode: selection?.mode ?? 'restore',
    restoreMethod: selection?.mode === 'restore' && !date ? 'height' : 'date',
    syncDate: date ?? null,
    syncHeight: selection?.height?.toString() ?? ''
  }
}

export function getAddAccountZcashHistoryDefaults(
  priorUsageDetected: boolean,
  inferredHeight: number | undefined,
  recoveryFloor: number
) {
  const suggestedHeight =
    isValidZcashBirthdayHeight(inferredHeight) && inferredHeight >= recoveryFloor
      ? inferredHeight
      : undefined
  const requireRestore = priorUsageDetected || suggestedHeight !== undefined
  return {
    defaults: {
      historyMode: requireRestore ? 'restore' : 'new',
      restoreMethod: suggestedHeight === undefined ? 'date' : 'height',
      syncDate: null,
      syncHeight: suggestedHeight === undefined ? '' : String(suggestedHeight)
    } satisfies ZcashHistoryDefaults,
    requireRestore,
    suggestedHeight
  }
}

export function getZcashHistoryRecoverySuggestion(
  result: Readonly<{ height: number; timestamp: number | null }>,
  suggestedHeight: number | undefined
) {
  if (suggestedHeight !== undefined && result.height > suggestedHeight) return null
  const date = result.timestamp ? getBirthdayDateFromBlockTimestamp(result.timestamp) : null
  return { height: result.height, date: date ? dayjs(date.format('YYYY-MM-DD')) : null }
}

export async function resolveZcashHistoryRecoveryDate(
  date: Dayjs,
  recoveryFloor: number,
  getBlockByTime: (timestamp: number) => Promise<number>
): Promise<number> {
  const height = await getBlockByTime(getUtcDayStartTimestamp(date))
  if (!isValidZcashBirthdayHeight(height)) {
    throw new Error('The Zcash network returned an invalid block height. Please try again.')
  }
  return Math.max(recoveryFloor, height)
}

type ValidationErrorKey = 'invalidHeight' | 'heightTooLow' | 'missingRecoveryDate'

export class ZcashHistoryValidationError extends Error {
  constructor(readonly key: ValidationErrorKey) {
    super(key)
  }
}

export async function resolveZcashHistorySelection(
  fields: Readonly<{
    historyMode: ZcashHistoryMode
    restoreMethod: ZcashRestoreMethod
    syncDate: Dayjs | null
    syncHeight: string
    exactHeight?: number
  }>,
  recoveryFloor: number,
  getBlockByTime: (timestamp: number) => Promise<number>
): Promise<ZcashHistorySelection> {
  if (fields.historyMode === 'new') return { mode: 'new' }
  if (fields.restoreMethod === 'date') {
    if (isValidZcashBirthdayHeight(fields.exactHeight) && fields.exactHeight >= recoveryFloor) {
      return {
        mode: 'restore',
        height: fields.exactHeight,
        date: fields.syncDate?.format('YYYY-MM-DD')
      }
    }
    if (!fields.syncDate) throw new ZcashHistoryValidationError('missingRecoveryDate')
    const height = await resolveZcashHistoryRecoveryDate(
      fields.syncDate,
      recoveryFloor,
      getBlockByTime
    )
    return { mode: 'restore', date: fields.syncDate.format('YYYY-MM-DD'), height }
  }
  const height = parseZcashBirthdayHeightInput(fields.syncHeight)
  if (height === null) throw new ZcashHistoryValidationError('invalidHeight')
  if (height < recoveryFloor) throw new ZcashHistoryValidationError('heightTooLow')
  return { mode: 'restore', height }
}
