import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { InlineEditableName } from '@/popup/components/account/InlineEditableName'
import { HardwareWalletLogo } from '@/popup/components/hardware/HardwareWalletLogo'
import { accountListKey } from '@/services/account/account-list-model'
import type {
  RegularAccountEntry,
  WalletAddAccountAction
} from '@/services/account/account-list-model'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import { NativeAccountItem } from './native-account-item'
import { RetainedAccountItem } from './retained-account-item'
import { GroupActionRow } from './group-action-row'

export function WalletGroup({
  entry,
  collapsed,
  catalogNetworksByAccount,
  addingWalletId,
  balancesHidden,
  onToggle,
  onRenameWallet,
  onSelect,
  onRenameAccount,
  onAddAccount,
  onImportPrivateKey,
  portfolioValueFor
}: {
  entry: RegularAccountEntry
  collapsed: boolean
  catalogNetworksByAccount: ReadonlyMap<string, readonly AccountNetworkView[]>
  addingWalletId: string | null
  balancesHidden: boolean
  onToggle: () => void
  onRenameWallet: (walletId: string, name: string) => Promise<void>
  onSelect: (target: AccountSwitchTarget) => void
  onRenameAccount: (walletId: string, accountId: string, name: string) => Promise<void>
  onAddAccount: (action: WalletAddAccountAction | null | undefined) => void
  onImportPrivateKey: () => void
  portfolioValueFor: (walletId: string, accountId: string) => AccountPortfolioValueSnapshot | null
}) {
  const { t } = useTranslation()
  return (
    <section
      aria-label={t('account.walletGroup', { name: entry.displayName })}
      className="border-b border-white/10"
    >
      <div className="flex h-11 min-w-0 items-center gap-2 pl-5 pr-3 pt-3">
        {(entry.hardwareVendor === 'ledger' || entry.hardwareVendor === 'keystone') && (
          <span
            className="shrink-0"
            aria-label={t('account.hardwareWallet', {
              vendor: entry.hardwareVendor === 'ledger' ? 'Ledger' : 'Keystone'
            })}
          >
            <HardwareWalletLogo vendor={entry.hardwareVendor} />
          </span>
        )}
        {entry.walletId ? (
          <InlineEditableName
            value={entry.displayName}
            kind="wallet"
            onSave={name => onRenameWallet(entry.walletId!, name)}
            className="min-w-0 flex-1 text-xs font-normal text-muted"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted">{entry.displayName}</span>
        )}
        <button
          type="button"
          aria-label={
            collapsed
              ? t('account.expand', { name: entry.displayName })
              : t('account.collapse', { name: entry.displayName })
          }
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
        >
          <Icon
            icon={collapsed ? 'lucide:chevron-down' : 'lucide:chevron-up'}
            width={16}
            height={16}
          />
        </button>
      </div>
      {!collapsed &&
        entry.accounts.map(item => {
          if (item.kind === 'native') {
            return (
              <NativeAccountItem
                key={accountListKey(item.account.walletId, item.account.accountId)}
                account={item.account}
                onSelect={onSelect}
                onRename={name =>
                  onRenameAccount(item.account.walletId, item.account.accountId, name)
                }
                portfolioValue={portfolioValueFor(item.account.walletId, item.account.accountId)}
                balancesHidden={balancesHidden}
              />
            )
          }
          const { wallet, account } = item
          return (
            <RetainedAccountItem
              key={accountListKey(wallet.id, account.id)}
              account={account}
              wallet={wallet}
              networks={catalogNetworksByAccount.get(accountListKey(wallet.id, account.id)) ?? []}
              onSelect={onSelect}
              onRenameAccount={name => onRenameAccount(wallet.id, account.id, name)}
              portfolioValue={portfolioValueFor(wallet.id, account.id)}
              balancesHidden={balancesHidden}
            />
          )
        })}
      {!collapsed && entry.addAccount && entry.walletId && (
        <GroupActionRow
          label={addingWalletId === entry.walletId ? t('account.adding') : t('account.addAccount')}
          adding={addingWalletId === entry.walletId}
          disabled={addingWalletId === entry.walletId}
          emphasizedIcon
          onClick={() => onAddAccount(entry.addAccount)}
        />
      )}
      {!collapsed && entry.kind === 'private-key' && (
        <GroupActionRow label={t('account.importPrivateKeyMenu')} onClick={onImportPrivateKey} />
      )}
    </section>
  )
}
