import { privateKeyNearAccountBlocked } from '@/popup/components/near/near-account-ui-model'
import type { PrivateKeyAddressPreview } from '@/services/wallet/private-key-preview'

export function keepSelectableAccounts(
  nextPreview: PrivateKeyAddressPreview,
  accountIds: readonly string[]
): readonly string[] {
  return accountIds.filter(accountId =>
    nextPreview.nearDiscovery?.accounts.some(
      account =>
        account.accountId === accountId &&
        !account.alreadyImported &&
        !privateKeyNearAccountBlocked({
          fullAccess: account.fullAccess,
          balanceYocto: account.balanceYocto,
          alreadyImported: account.alreadyImported
        })
    )
  )
}

export function nearDiscoveryListAccounts(preview: PrivateKeyAddressPreview): readonly (NonNullable<
  PrivateKeyAddressPreview['nearDiscovery']
>['accounts'][number] & {
  readonly balanceState: 'ready'
})[] {
  return (preview.nearDiscovery?.accounts ?? []).map(account => ({
    ...account,
    balanceState: 'ready' as const
  }))
}
