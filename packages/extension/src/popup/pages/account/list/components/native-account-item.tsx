import { Icon } from '@iconify/react'
import { DropdownMenuItem } from '@/popup/components/ui/dropdown-menu'
import { useNavigate } from '@/popup/provider/Router'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { AccountSwitchTarget } from '@/popup/hooks/useAccountSwitch'
import { AccountMenuItems } from './account-menu-items'
import { AccountRow } from './account-row'

export function NativeAccountItem({
  account,
  onSelect,
  onRename,
  portfolioValue,
  balancesHidden
}: {
  account: AccountNetworksView
  onSelect: (target: AccountSwitchTarget) => void
  onRename: (name: string) => Promise<void>
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
}) {
  const { navigate } = useNavigate()
  const isPrivateKey = account.walletSource.kind === 'private-key'
  const isHardware = account.walletSource.kind === 'hardware'
  const hasNear = account.networks.some(network => network.chain.family === 'near')
  const isLedger = isHardware && account.walletSource.hardware.vendor === 'ledger'
  return (
    <AccountRow
      name={account.accountDisplayName}
      networks={account.networks}
      active={account.active}
      onSelect={() =>
        onSelect({
          accountId: account.accountId,
          walletId: account.walletId,
          name: account.accountDisplayName
        })
      }
      onRename={onRename}
      portfolioValue={portfolioValue}
      balancesHidden={balancesHidden}
      className={isPrivateKey ? 'min-h-[60px]' : 'min-h-[67px]'}
    >
      <AccountMenuItems
        target={{ kind: 'catalog', walletId: account.walletId, accountId: account.accountId }}
        ledger={isLedger}
      />
      {!isHardware && (isPrivateKey || hasNear) && (
        <DropdownMenuItem
          onSelect={() =>
            navigate(
              `/export-private-key?${new URLSearchParams({
                walletId: account.walletId,
                accountId: account.accountId
              })}`
            )
          }
        >
          <Icon icon="lucide:key-round" className="mr-2 h-4 w-4" />
          {hasNear ? 'Private Key' : 'Export private key'}
        </DropdownMenuItem>
      )}
    </AccountRow>
  )
}
