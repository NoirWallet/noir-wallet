import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { DropdownMenuItem } from '@/popup/components/ui/dropdown-menu'
import { useNavigate } from '@/popup/provider/Router'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import {
  AccountPreferenceItems,
  type AccountPreferenceTarget
} from '@/popup/components/account/AccountPreferenceItems'

function LedgerNetworksMenuItem({ walletId, accountId }: { walletId: string; accountId: string }) {
  const { t } = useTranslation()
  return (
    <DropdownMenuItem
      onClick={event => {
        event.stopPropagation()
        openHardwareConnectTab('ledger', { walletId, accountId })
      }}
    >
      <Icon icon="lucide:network" className="mr-2 h-4 w-4" />
      {t('account.addNetworks')}
    </DropdownMenuItem>
  )
}

export function AccountMenuItems({
  target,
  ledger = false
}: {
  target: AccountPreferenceTarget
  ledger?: boolean
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const walletId = target.walletId
  const accountId = target.kind === 'retained' ? target.account.id : target.accountId
  const query = new URLSearchParams({ walletId, accountId })
  return (
    <>
      <DropdownMenuItem onSelect={() => navigate(`/account-detail?${query}`)}>
        <Icon icon="lucide:wallet" className="mr-2 h-4 w-4" />
        {t('portfolio.accountDetails')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => navigate(`/addresses-list?${query}`)}>
        <Icon icon={ledger ? 'lucide:qr-code' : 'lucide:scan-qr-code'} className="mr-2 h-4 w-4" />
        {t('account.addresses')}
      </DropdownMenuItem>
      {ledger && <LedgerNetworksMenuItem walletId={walletId} accountId={accountId} />}
      <AccountPreferenceItems target={target} />
    </>
  )
}
