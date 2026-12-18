import { getResponseErrorMessage } from '@/lib/errors'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { isValidZcashBirthdayHeight } from '@/core/wallet/birthday-height'
import { isHistoryDay, isHistoryJob, type ZcashHistoryStatus } from '@/lib/zcash-history-extension'
import type { Network, WalletItem } from '@/types'

export function getWalletResyncBirthdayHeight(wallet: WalletItem, network: Network): number {
  let earliest: number | undefined
  for (const account of wallet.accounts) {
    if (
      !isAccountNetworkEnabled(account, network, 'zcash') &&
      !account.networkZcashHistoryConfigured?.[network]
    )
      continue
    const height = account.networkBirthdayHeights
      ? account.networkBirthdayHeights[network]
      : account.birthdayHeight
    if (!isValidZcashBirthdayHeight(height)) return 0
    earliest = earliest === undefined ? height : Math.min(earliest, height)
  }
  return earliest ?? 0
}

function responseRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function resyncZcashWallet(input: {
  readonly walletId: string
  readonly accountId: string
  readonly birthdayHeight: number
  readonly requiredOnNetwork?: Network
}): Promise<void> {
  const response = responseRecord(
    await chrome.runtime.sendMessage({
      type: 'RESYNC_ZCASH_WALLET',
      ...input
    })
  )
  if (response?.success === true) return
  throw new Error(getResponseErrorMessage(response) ?? 'Zcash resync could not be started')
}

type RecoveryAccount = { walletId: string; accountId: string }

type HistoryStatusRequest =
  | { type: 'ZCASH_HISTORY_STATUS' }
  | { type: 'ZCASH_HISTORY_START'; day: string }
  | { type: 'ZCASH_HISTORY_RESUME' }

async function requestHistoryData(
  account: RecoveryAccount,
  request: HistoryStatusRequest | { type: 'ZCASH_HISTORY_MONTH'; month: string }
) {
  const response = responseRecord(await chrome.runtime.sendMessage({ ...request, ...account }))
  const data = responseRecord(response?.data)
  if (response?.success === true && data) return data
  throw new Error(getResponseErrorMessage(response) ?? 'Unable to load Zcash history.')
}

async function requestHistoryStatus(
  account: RecoveryAccount,
  request: HistoryStatusRequest
): Promise<ZcashHistoryStatus> {
  const { startDay, endDay, minDay, job, compatible, compatibilityReason } =
    await requestHistoryData(account, request)
  if (
    !isHistoryDay(startDay) ||
    !isHistoryDay(endDay) ||
    !isHistoryDay(minDay) ||
    typeof compatible !== 'boolean' ||
    (compatibilityReason !== undefined &&
      compatibilityReason !== 'needsSync' &&
      compatibilityReason !== 'unverifiedSpendIndex') ||
    (job !== null && !isHistoryJob(job))
  ) {
    throw new Error('Unable to read Zcash history status.')
  }
  return {
    startDay,
    endDay,
    minDay,
    compatible,
    job,
    ...(compatibilityReason ? { compatibilityReason } : {})
  }
}

export const zcashHistoryClient = {
  getStatus: (account: RecoveryAccount) =>
    requestHistoryStatus(account, { type: 'ZCASH_HISTORY_STATUS' }),
  async getMonth(account: RecoveryAccount, month: string): Promise<ReadonlySet<string>> {
    const { scannedDays } = await requestHistoryData(account, {
      type: 'ZCASH_HISTORY_MONTH',
      month
    })
    if (
      !Array.isArray(scannedDays) ||
      !scannedDays.every(day => isHistoryDay(day) && day.slice(0, 7) === month)
    ) {
      throw new Error('Unable to read Zcash history coverage.')
    }
    return new Set(scannedDays)
  },
  start: (account: RecoveryAccount, day: string) =>
    requestHistoryStatus(account, { type: 'ZCASH_HISTORY_START', day }),
  resume: (account: RecoveryAccount) =>
    requestHistoryStatus(account, { type: 'ZCASH_HISTORY_RESUME' })
}
