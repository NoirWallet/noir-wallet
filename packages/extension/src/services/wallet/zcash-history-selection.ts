import type { Dayjs } from 'dayjs'
import {
  normalizeZcashHistoryRecoveryHeight,
  planZcashHistorySelection,
  type ZcashHistorySelection,
  type ZcashHistorySelectionFields
} from '@/core/wallet/zcash-history-selection'
import { getUtcDayStartTimestamp } from '@/lib/zcash-birthday'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

export async function resolveZcashHistoryRecoveryDate(date: Dayjs, recoveryFloor: number) {
  const height = await zcashWalletRuntimeClient.getBlockByTime(getUtcDayStartTimestamp(date))
  return normalizeZcashHistoryRecoveryHeight(height, recoveryFloor)
}

export async function resolveZcashHistorySelection(
  fields: ZcashHistorySelectionFields,
  recoveryFloor: number
): Promise<ZcashHistorySelection> {
  const plan = planZcashHistorySelection(fields, recoveryFloor)
  if (plan.mode !== 'lookup-date') return plan
  const height = await resolveZcashHistoryRecoveryDate(plan.date, recoveryFloor)
  return { mode: 'restore', date: plan.date.format('YYYY-MM-DD'), height }
}
