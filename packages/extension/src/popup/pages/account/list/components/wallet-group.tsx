import { useTranslation } from '@/i18n'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import { Icon } from '@iconify/react'
import { useNavigate } from '@/popup/provider/Router'
import { nativeHardwareWalletClient } from '@/services/hardware/native-hardware-wallet-client'
import { InlineEditableName } from '@/popup/components/account/InlineEditableName'
import { HardwareWalletLogo } from '@/popup/components/hardware/HardwareWalletLogo'
import { accountListKey } from '@/services/account/account-list-model'
import type { RegularAccountEntry } from '@/services/account/account-list-model'
import { GroupActionRow } from './group-action-row'
import { AccountListItem, type AccountItemBindings } from './account-list-item'

export function WalletGroup({
  entry,
  collapsed,
  bindings,
  onToggle
}: {
  entry: RegularAccountEntry
  collapsed: boolean
  bindings: AccountItemBindings
  onToggle: () => void
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { walletId } = entry
  const adding = bindings.addingWalletId === walletId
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
        {walletId ? (
          <InlineEditableName
            value={entry.displayName}
            kind="wallet"
            onSave={async name => {
              await nativeHardwareWalletClient.renameWallet(walletId, name)
            }}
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
        entry.accounts.map(item => (
          <AccountListItem
            key={
              item.kind === 'native'
                ? accountListKey(item.account.walletId, item.account.accountId)
                : accountListKey(item.wallet.id, item.account.id)
            }
            item={item}
            bindings={bindings}
          />
        ))}
      {!collapsed && entry.addAccount && entry.walletId && (
        <GroupActionRow
          label={adding ? t('account.adding') : t('account.addAccount')}
          adding={adding}
          emphasizedIcon
          onClick={() => bindings.addAccount(entry.addAccount)}
        />
      )}
      {!collapsed && entry.kind === 'private-key' && (
        <GroupActionRow
          label={t('account.importPrivateKeyMenu')}
          onClick={() => navigate('/import-private-key')}
        />
      )}
      {!collapsed && entry.kind === 'ledger' && (
        <GroupActionRow
          label={t('hardware.connectLedger')}
          onClick={() => openHardwareConnectTab('ledger')}
        />
      )}
    </section>
  )
}
