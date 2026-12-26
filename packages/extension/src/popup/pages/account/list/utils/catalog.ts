import { accountListKey } from '@/popup/services/account-list-model'
import type {
  AccountNetworkView,
  AccountNetworksView
} from '@/popup/services/account-networks-client'

export function catalogNetworksByAccount(
  accounts: readonly AccountNetworksView[]
): Map<string, readonly AccountNetworkView[]> {
  return new Map(
    accounts.map(account => [accountListKey(account.walletId, account.accountId), account.networks])
  )
}
