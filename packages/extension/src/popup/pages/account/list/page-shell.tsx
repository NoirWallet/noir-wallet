import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'
import { useNavigate } from '@/popup/provider/Router'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import type { useAddAccount } from './hooks/use-add-account'
import type { useCatalog } from './hooks/use-catalog'
import type { useRename } from './hooks/use-rename'
import type { useVisibleList } from './hooks/use-visible-list'
import { ListHeader } from './components/list-header'
import { ListStatus } from './components/list-status'
import { PinnedSection } from './components/pinned-section'
import { HiddenSection } from './components/hidden-section'
import { WalletGroup } from './components/wallet-group'

export function PageShell({
  catalog,
  list,
  addAccount,
  rename,
  onSelect,
  onAddWallet
}: {
  readonly catalog: ReturnType<typeof useCatalog>
  readonly list: ReturnType<typeof useVisibleList>
  readonly addAccount: ReturnType<typeof useAddAccount>
  readonly rename: ReturnType<typeof useRename>
  readonly onSelect: (target: AccountSwitchTarget) => void
  readonly onAddWallet: () => void
}) {
  const { t } = useTranslation()
  const { navigate, replace } = useNavigate()
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const empty = list.wallets.length === 0 && list.nativeAccounts.length === 0

  return (
    <div className="page-container">
      <ListHeader onClose={() => replace('/')} />

      <div className="page-content min-h-0 !px-0 !pt-2">
        <div>
          <div>
            {catalog.loading || empty ? (
              <ListStatus
                loading={catalog.loading}
                catalogError={catalog.catalogError}
                networksLoading={catalog.networksLoading}
                onRetry={() => void catalog.loadCatalog()}
              />
            ) : (
              <>
                <PinnedSection
                  accounts={list.pinnedAccounts}
                  wallets={list.wallets}
                  catalogNetworksByAccount={list.catalogNetworksByAccount}
                  walletAddAccountActions={list.walletAddAccountActions}
                  addingWalletId={addAccount.addingWalletId}
                  balancesHidden={list.balancesHidden}
                  onSelect={onSelect}
                  onRenameAccount={rename.renameAccount}
                  onAddAccount={addAccount.addAccount}
                  portfolioValueFor={list.portfolioValueFor}
                />

                {list.regularEntries.map(entry => (
                  <WalletGroup
                    key={entry.id}
                    entry={entry}
                    collapsed={Boolean(collapsedGroups[entry.id])}
                    catalogNetworksByAccount={list.catalogNetworksByAccount}
                    addingWalletId={addAccount.addingWalletId}
                    balancesHidden={list.balancesHidden}
                    onToggle={() =>
                      setCollapsedGroups(state => ({ ...state, [entry.id]: !state[entry.id] }))
                    }
                    onRenameWallet={rename.renameWallet}
                    onSelect={onSelect}
                    onRenameAccount={rename.renameAccount}
                    onAddAccount={addAccount.addAccount}
                    onImportPrivateKey={() => navigate('/import-private-key')}
                    portfolioValueFor={list.portfolioValueFor}
                  />
                ))}

                <HiddenSection
                  accounts={list.hiddenAccounts}
                  wallets={list.wallets}
                  catalogNetworksByAccount={list.catalogNetworksByAccount}
                  walletAddAccountActions={list.walletAddAccountActions}
                  addingWalletId={addAccount.addingWalletId}
                  balancesHidden={list.balancesHidden}
                  onSelect={onSelect}
                  onRenameAccount={rename.renameAccount}
                  onAddAccount={addAccount.addAccount}
                  portfolioValueFor={list.portfolioValueFor}
                />
              </>
            )}
          </div>
        </div>
      </div>

      <div className="page-footer bg-background !px-4">
        <Button onClick={onAddWallet} size="wallet" className="w-full text-background">
          <Icon icon="lucide:plus" width={16} height={16} />
          {t('account.addWalletButton')}
        </Button>
      </div>
    </div>
  )
}
