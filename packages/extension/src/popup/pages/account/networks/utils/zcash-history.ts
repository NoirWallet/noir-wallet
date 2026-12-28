import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { AccountData } from '@/types'

export type ZcashHistory = 'new' | 'date' | 'height'

export function shouldChooseZcashHistory(
  account: AccountData,
  selected: readonly AccountNetworkFamily[]
): boolean {
  const enablingZcash =
    selected.includes('zcash') &&
    account.networkSelections?.[DEFAULT_NETWORK]?.includes('zcash') === false
  return (
    enablingZcash &&
    !((account.networkBirthdayHeights?.[DEFAULT_NETWORK] ?? 0) > 0) &&
    !account.networkZcashHistoryConfigured?.[DEFAULT_NETWORK]
  )
}
