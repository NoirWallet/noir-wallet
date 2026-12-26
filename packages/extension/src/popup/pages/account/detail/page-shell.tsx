import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useNavigate } from '@/popup/provider/Router'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import { zcashSettingsPath } from '@/services/account/account-network-presentation'
import { Profile } from './components/profile'
import { ActionRow } from './components/action-row'
import { MoreMenu } from './components/more-menu'
import { RenameDialog } from './components/rename-dialog'
import { RemoveConfirmDialog } from './components/remove-confirm-dialog'
import { RemoveWalletDialog } from './components/remove-wallet-dialog'
import type { MenuActionKind } from './utils/menu'
import type { FullDetailScope } from './utils/scope'
import type { useRename } from './hooks/use-rename'
import type { useRemoval } from './hooks/use-removal'

export function PageShell({
  scope,
  rename,
  removal
}: {
  readonly scope: FullDetailScope
  readonly rename: ReturnType<typeof useRename>
  readonly removal: ReturnType<typeof useRemoval>
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { walletId, accountId, accountName, wallet, account, capabilities, menuItems } = scope
  const query = new URLSearchParams({ walletId, accountId })

  const runMenuAction = (action: MenuActionKind) => {
    if (action === 'zcash-settings') {
      navigate(zcashSettingsPath(walletId, accountId))
      return
    }
    if (action === 'ledger-add-networks') {
      openHardwareConnectTab('ledger', { walletId, accountId })
      return
    }
    if (action === 'account-networks') {
      navigate(`/account-networks?${query}`)
      return
    }
    if (action === 'export-viewing-key') {
      navigate(`/export-viewing-key?${query}`)
      return
    }
    if (action === 'view-seed-phrase') {
      navigate(`/view-seed-phrase?${query}`)
      return
    }
    if (action === 'export-private-key') {
      navigate(`/export-private-key?${query}`)
    }
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t('account.detailsTitle')}
        showBack
        rightContent={
          <MoreMenu
            walletId={walletId}
            accountId={accountId}
            account={account}
            isCurrentAccount={capabilities.isCurrentAccount}
            zcashEnabled={capabilities.zcashEnabled}
          />
        }
      />

      <div className="page-content min-h-0 !px-0 !pt-4">
        <Profile walletId={walletId} name={accountName} />

        <div>
          <ActionRow
            icon="lucide:pencil-line"
            label={t('common.rename')}
            hover="card"
            onClick={() => rename.openRename(accountName)}
          />
          <ActionRow
            icon="lucide:layers-3"
            label={t('portfolio.address')}
            onClick={() => navigate(`/addresses-list?${query}`)}
          />
          {menuItems.map(item => (
            <ActionRow
              key={item.labelKey}
              icon={item.icon}
              label={t(item.labelKey)}
              value={item.valueKey ? t(item.valueKey, item.valueParams) : undefined}
              onClick={item.action ? () => runMenuAction(item.action!) : undefined}
            />
          ))}
        </div>

        <ActionRow
          icon="lucide:trash-2"
          label={t('account.deleteAccount')}
          danger
          onClick={() => void removal.startRemoval(scope)}
        />
      </div>
      {wallet && (
        <RemoveWalletDialog
          open={removal.removeWalletOpen}
          removing={removal.removing}
          walletId={walletId}
          accountId={accountId}
          removesLastWallet={removal.removesLastWallet}
          onOpenChange={removal.onWalletDialogOpenChange}
          onRemove={verification => removal.removeVerifiedWallet(scope, verification)}
          onCancel={removal.closeWalletRemoval}
          onViewBackup={() =>
            navigate(`/view-seed-phrase?walletId=${encodeURIComponent(walletId)}`)
          }
          onBusyChange={removal.onWalletBusyChange}
        />
      )}
      {removal.removeConfirm && (
        <RemoveConfirmDialog
          confirm={removal.removeConfirm}
          phase={removal.phase}
          removing={removal.removing}
          onOpenChange={removal.onConfirmDialogOpenChange}
          onCancel={removal.cancelConfirm}
          onConfirm={() => void removal.executeConfirmedRemoval(scope)}
        />
      )}
      <RenameDialog
        open={rename.renameOpen}
        draft={rename.renameDraft}
        renaming={rename.renaming}
        onOpenChange={rename.setRenameOpen}
        onDraftChange={rename.setRenameDraft}
        onSave={() => void rename.saveRename()}
      />
    </div>
  )
}
