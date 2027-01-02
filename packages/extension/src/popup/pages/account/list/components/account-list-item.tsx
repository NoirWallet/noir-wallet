import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { getAccountDisplayName } from '@/lib/format'
import { DropdownMenuItem } from '@/popup/components/ui/dropdown-menu'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  accountListKey,
  type RegularAccountItem,
  type WalletAddAccountAction
} from '@/services/account/account-list-model'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import type { useVisibleList } from '../hooks/use-visible-list'
import type { useAddAccount } from '../hooks/use-add-account'
import { AccountMenuItems } from './account-menu-items'
import { AccountRow } from './account-row'

export type AccountItemBindings = ReturnType<typeof useAddAccount> & {
  list: ReturnType<typeof useVisibleList>
  onSelect: (target: AccountSwitchTarget) => void
}

export function AccountListItem({
  item,
  bindings,
  addAccount
}: {
  item: RegularAccountItem
  bindings: AccountItemBindings
  addAccount?: WalletAddAccountAction
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { list, addingWalletId, onSelect } = bindings
  const { currentWalletId, getCurrentAccount, accountDisplayNames } = useWalletStore()
  const walletId = item.kind === 'native' ? item.account.walletId : item.wallet.id
  const accountId = item.kind === 'native' ? item.account.accountId : item.account.id
  const name =
    item.kind === 'native'
      ? item.account.accountDisplayName
      : getAccountDisplayName(walletId, accountId, item.account.name, accountDisplayNames)
  const native = item.kind === 'native' ? item.account : undefined
  const source = native?.walletSource
  const isPrivateKey = source?.kind === 'private-key'
  const hasNear = native?.networks.some(network => network.chain.family === 'near')
  const ledger =
    item.kind === 'retained'
      ? item.wallet.keySource === 'ledger'
      : source?.kind === 'hardware' && source.hardware.vendor === 'ledger'
  return (
    <AccountRow
      name={name}
      networks={
        native?.networks ??
        list.catalogNetworksByAccount.get(accountListKey(walletId, accountId)) ??
        []
      }
      active={
        native?.active ?? (currentWalletId === walletId && getCurrentAccount()?.id === accountId)
      }
      onSelect={() => onSelect({ walletId, accountId, name })}
      onRename={value => zcashWalletRuntimeClient.renameAccount(walletId, accountId, value)}
      portfolioValue={list.portfolioValueFor(walletId, accountId)}
      balancesHidden={list.balancesHidden}
      className={!native || isPrivateKey ? 'min-h-[60px]' : 'min-h-[67px]'}
    >
      <AccountMenuItems
        target={
          item.kind === 'retained'
            ? { kind: 'retained', walletId, account: item.account }
            : { kind: 'catalog', walletId, accountId }
        }
        ledger={ledger}
      />
      {native && source?.kind !== 'hardware' && (isPrivateKey || hasNear) && (
        <DropdownMenuItem
          onSelect={() =>
            navigate(`/export-private-key?${new URLSearchParams({ walletId, accountId })}`)
          }
        >
          <Icon icon="lucide:key-round" className="mr-2 h-4 w-4" />
          {hasNear ? 'Private Key' : 'Export private key'}
        </DropdownMenuItem>
      )}
      {!native && addAccount && (
        <DropdownMenuItem
          disabled={addingWalletId === walletId}
          onClick={event => {
            event.stopPropagation()
            bindings.addAccount(addAccount)
          }}
        >
          <Icon icon="lucide:plus" className="mr-2 h-4 w-4" />
          {t('account.addAccountMenu')}
        </DropdownMenuItem>
      )}
    </AccountRow>
  )
}
