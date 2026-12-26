import { AddressesList } from '@/popup/pages/account/address-list/page'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'

export function PageShell({ receiveAccount }: { readonly receiveAccount: ActiveAccountIdentity }) {
  return (
    <AddressesList
      key={`${receiveAccount.walletId}:${receiveAccount.accountId}`}
      receive
      receiveAccount={receiveAccount}
    />
  )
}
