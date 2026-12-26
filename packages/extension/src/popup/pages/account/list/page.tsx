import type { AccountSwitchProps } from '@/popup/hooks/useAccountSwitch'
import { useAddAccount } from './hooks/use-add-account'
import { useAddWallet } from './hooks/use-add-wallet'
import { useCatalog } from './hooks/use-catalog'
import { useRename } from './hooks/use-rename'
import { useSwitchAccount } from './hooks/use-switch-account'
import { useVisibleList } from './hooks/use-visible-list'
import { PageShell } from './page-shell'

export function AccountList({ onSwitchAccount }: AccountSwitchProps) {
  const catalog = useCatalog()
  const list = useVisibleList(catalog.networkCatalog)
  const onSelect = useSwitchAccount(onSwitchAccount, catalog.networkCatalog)
  const addWallet = useAddWallet()
  const addAccount = useAddAccount()
  const rename = useRename()

  return (
    <PageShell
      catalog={catalog}
      list={list}
      addAccount={addAccount}
      rename={rename}
      onSelect={onSelect}
      onAddWallet={() => void addWallet()}
    />
  )
}
