import { accountListKey, hasAccountMenuAddAction } from '@/services/account/account-list-model'
import type { AccountListItem, WalletAddAccountAction } from '@/services/account/account-list-model'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import type { WalletItem } from '@/types'
import { NativeAccountItem } from './native-account-item'
import { RetainedAccountItem } from './retained-account-item'

export function SpecialAccountItem({
  account,
  wallets,
  catalogNetworksByAccount,
  walletAddAccountActions,
  addingWalletId,
  balancesHidden,
  onSelect,
  onRenameAccount,
  onAddAccount,
  portfolioValueFor
}: {
  account: AccountListItem
  wallets: readonly WalletItem[]
  catalogNetworksByAccount: ReadonlyMap<string, readonly AccountNetworkView[]>
  walletAddAccountActions: ReadonlyMap<string, WalletAddAccountAction>
  addingWalletId: string | null
  balancesHidden: boolean
  onSelect: (target: AccountSwitchTarget) => void
  onRenameAccount: (walletId: string, accountId: string, name: string) => Promise<void>
  onAddAccount: (action: WalletAddAccountAction | null | undefined) => void
  portfolioValueFor: (walletId: string, accountId: string) => AccountPortfolioValueSnapshot | null
}) {
  if (account.nativeAccount) {
    const nativeAccount = account.nativeAccount
    return (
      <NativeAccountItem
        account={nativeAccount}
        onSelect={onSelect}
        onRename={name => onRenameAccount(nativeAccount.walletId, nativeAccount.accountId, name)}
        portfolioValue={portfolioValueFor(nativeAccount.walletId, nativeAccount.accountId)}
        balancesHidden={balancesHidden}
      />
    )
  }

  const wallet = wallets.find(item => item.id === account.walletId)
  if (!wallet) return null
  const accountData = wallet.accounts.find(item => item.id === account.id)
  if (!accountData) return null

  return (
    <RetainedAccountItem
      account={accountData}
      wallet={wallet}
      networks={catalogNetworksByAccount.get(accountListKey(wallet.id, account.id)) ?? []}
      onSelect={onSelect}
      onRenameAccount={name => onRenameAccount(wallet.id, account.id, name)}
      onAddAccount={
        hasAccountMenuAddAction(wallet, walletAddAccountActions.get(wallet.id))
          ? () => onAddAccount(walletAddAccountActions.get(wallet.id))
          : undefined
      }
      addingAccount={addingWalletId === wallet.id}
      portfolioValue={portfolioValueFor(wallet.id, account.id)}
      balancesHidden={balancesHidden}
    />
  )
}
