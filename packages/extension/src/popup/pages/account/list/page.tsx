import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'
import { useNavigate } from '@/popup/provider/Router'
import { ListHeader } from './components/list-header'
import { ListStatus } from './components/list-status'
import { SpecialAccounts } from './components/special-accounts'
import { WalletGroup } from './components/wallet-group'
import type { AccountSwitchProps } from '@/popup/hooks/useAccountSwitch'
import { useAddAccount } from './hooks/use-add-account'
import { useAddWallet } from './hooks/use-add-wallet'
import { useCatalog } from './hooks/use-catalog'
import { useSwitchAccount } from './hooks/use-switch-account'
import { useVisibleList } from './hooks/use-visible-list'

export function AccountList({ onSwitchAccount }: AccountSwitchProps) {
  const catalog = useCatalog()
  const list = useVisibleList(catalog.networkCatalog)
  const onSelect = useSwitchAccount(onSwitchAccount, catalog.networkCatalog)
  const addWallet = useAddWallet()
  const bindings = { list, onSelect, ...useAddAccount() }

  const { t } = useTranslation()
  const { replace } = useNavigate()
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
                <SpecialAccounts kind="pinned" bindings={bindings} />

                {list.regularEntries.map(entry => (
                  <WalletGroup
                    key={entry.id}
                    entry={entry}
                    collapsed={Boolean(collapsedGroups[entry.id])}
                    bindings={bindings}
                    onToggle={() =>
                      setCollapsedGroups(state => ({ ...state, [entry.id]: !state[entry.id] }))
                    }
                  />
                ))}

                <SpecialAccounts kind="hidden" bindings={bindings} />
              </>
            )}
          </div>
        </div>
      </div>

      <div className="page-footer bg-background !px-4">
        <Button onClick={addWallet} size="wallet" className="w-full text-background">
          <Icon icon="lucide:plus" width={16} height={16} />
          {t('account.addWalletButton')}
        </Button>
      </div>
    </div>
  )
}
