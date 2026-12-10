import { getResponseErrorMessage } from '@/lib/errors'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { isValidZcashBirthdayHeight } from '@/core/wallet/birthday-height'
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
