import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { DropdownMenuItem } from '@/popup/components/ui/dropdown-menu'
import { useWalletStore } from '@/store/wallet-store'
import { getAccountDisplayName } from '@/lib/format'
import type { AccountData, WalletItem } from '@/types'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import { AccountMenuItems } from './account-menu-items'
import { AccountRow } from './account-row'

export function RetainedAccountItem({
  account,
  wallet,
  networks,
  onSelect,
  onAddAccount,
  onRenameAccount,
  addingAccount = false,
  portfolioValue,
  balancesHidden
}: {
  account: AccountData
  wallet: WalletItem
  networks: readonly AccountNetworkView[]
  onSelect: (target: AccountSwitchTarget) => void
  onAddAccount?: () => void
  onRenameAccount: (name: string) => Promise<void>
  addingAccount?: boolean
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
}) {
  const { t } = useTranslation()
  const { currentWalletId, getCurrentAccount, accountDisplayNames } = useWalletStore()
  const currentAccount = getCurrentAccount()

  const displayName = getAccountDisplayName(
    wallet.id,
    account.id,
    account.name,
    accountDisplayNames
  )

  const isActiveAccount = currentWalletId === wallet.id && currentAccount?.id === account.id

  return (
    <AccountRow
      name={displayName}
      networks={networks}
      active={isActiveAccount}
      onSelect={() => onSelect({ accountId: account.id, walletId: wallet.id, name: displayName })}
      onRename={onRenameAccount}
      portfolioValue={portfolioValue}
      balancesHidden={balancesHidden}
      className="min-h-[60px]"
    >
      <AccountMenuItems
        target={{ kind: 'retained', walletId: wallet.id, account }}
        ledger={wallet.keySource === 'ledger'}
      />
      {onAddAccount && (
        <DropdownMenuItem
          disabled={addingAccount}
          onClick={e => {
            e.stopPropagation()
            onAddAccount()
          }}
        >
          <Icon icon="lucide:plus" className="mr-2 h-4 w-4" />
          {t('account.addAccountMenu')}
        </DropdownMenuItem>
      )}
    </AccountRow>
  )
}
