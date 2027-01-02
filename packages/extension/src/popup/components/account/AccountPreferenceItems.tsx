import { presentError } from '@/lib/errors'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { useSettingsStore } from '@/store/settings-store'
import { toast } from '@/store/toast-store'
import type { AccountData } from '@/types'
import {
  importedAccountFlags,
  importedAccountPreferenceKeys
} from '@/core/wallet/imported-account-preferences'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { DropdownMenuItem } from '../ui/dropdown-menu'

export type AccountPreferenceTarget = { walletId: string } & (
  | { kind: 'retained'; account: AccountData }
  | { kind: 'catalog'; accountId: string }
)

export function AccountPreferenceItems({ target }: { target: AccountPreferenceTarget }) {
  const { t } = useTranslation()
  const preferences = useSettingsStore(state => state.importedAccountPreferences)
  const { walletId } = target
  const { isPinned, isHidden } =
    target.kind === 'retained'
      ? target.account
      : importedAccountFlags(DEFAULT_NETWORK, walletId, target.accountId, preferences)

  async function update(field: 'isPinned' | 'isHidden', enabled: boolean) {
    try {
      if (target.kind === 'catalog') {
        const keys = importedAccountPreferenceKeys(DEFAULT_NETWORK, walletId, target.accountId)
        useSettingsStore.getState().setImportedAccountPreference(keys[field], enabled)
      } else if (field === 'isPinned') {
        await zcashWalletRuntimeClient.setAccountPinned(walletId, target.account.id, enabled)
      } else {
        await zcashWalletRuntimeClient.setAccountHidden(walletId, target.account.id, enabled)
      }
    } catch (error) {
      toast.error(presentError(error, t, t('account.updateFailed')))
    }
  }

  return (
    <>
      <DropdownMenuItem onSelect={() => void update('isPinned', !isPinned)}>
        <Icon icon={isPinned ? 'lucide:pin-off' : 'lucide:pin'} className="mr-2 h-4 w-4" />
        {isPinned ? t('account.unpin') : t('account.pin')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void update('isHidden', !isHidden)}>
        <Icon icon={isHidden ? 'lucide:eye' : 'lucide:eye-off'} className="mr-2 h-4 w-4" />
        {isHidden ? t('account.showAccount') : t('account.hideAccount')}
      </DropdownMenuItem>
    </>
  )
}
