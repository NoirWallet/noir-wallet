import { useTranslation } from '@/i18n'
import { accountListKey } from '@/services/account/account-list-model'
import type { AccountListItem, WalletAddAccountAction } from '@/services/account/account-list-model'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import type { WalletItem } from '@/types'
import { SpecialAccountItem } from './special-account-item'

export function HiddenSection({
  accounts,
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
  accounts: readonly AccountListItem[]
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
  const { t } = useTranslation()
  if (accounts.length === 0) return null
  return (
    <div>
      <div className="px-5 py-3">
        <span className="text-sm font-medium text-muted">
          {t('account.hidden', { count: accounts.length })}
        </span>
      </div>
      <div>
        {accounts.map(account => (
          <SpecialAccountItem
            key={accountListKey(account.walletId, account.id)}
            account={account}
            wallets={wallets}
            catalogNetworksByAccount={catalogNetworksByAccount}
            walletAddAccountActions={walletAddAccountActions}
            addingWalletId={addingWalletId}
            balancesHidden={balancesHidden}
            onSelect={onSelect}
            onRenameAccount={onRenameAccount}
            onAddAccount={onAddAccount}
            portfolioValueFor={portfolioValueFor}
          />
        ))}
      </div>
    </div>
  )
}
