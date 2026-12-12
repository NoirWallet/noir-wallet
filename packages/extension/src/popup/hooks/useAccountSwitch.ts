import { useState } from 'react'
import { isWalletLockedError } from '@/lib/errors'
import { resolveEffectiveAccountNetworks } from '../lib/effective-active-account'
import type { SwitcherAccount } from '../services/account-list-model'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '../services/account-networks-client'
import { useNavigate } from '../provider/Router'
import { zcashWalletRuntimeClient } from '../services/zcash-wallet-runtime-client'
import { useDialog } from './useDialog'

export type AccountSwitchTarget = Pick<SwitcherAccount, 'walletId' | 'accountId' | 'name'>

export interface AccountSwitchProps {
  readonly onSwitchAccount: (
    account: AccountSwitchTarget,
    catalog: AccountNetworksCatalogView | null
  ) => void
}

export function useAccountSwitch() {
  const { replace } = useNavigate()
  const { alert } = useDialog()
  const [switchingTo, setSwitchingTo] = useState<
    (AccountSwitchTarget & { confirmed: boolean; preview: AccountNetworksView | null }) | null
  >(null)

  const switchAccount: AccountSwitchProps['onSwitchAccount'] = async (
    { walletId, accountId, name },
    catalog
  ) => {
    if (switchingTo) return
    const preview = resolveEffectiveAccountNetworks(catalog?.accounts ?? [], walletId, accountId)
    const target = { walletId, accountId, name, preview }
    setSwitchingTo({ ...target, confirmed: false })
    replace('/')
    try {
      await zcashWalletRuntimeClient.switchAccount(walletId, accountId)
      setSwitchingTo({ ...target, confirmed: true })
    } catch (error) {
      setSwitchingTo(null)
      if (isWalletLockedError(error)) {
        replace('/unlock?redirect=%2F')
        return
      }
      void alert({
        title: 'Unable to switch account',
        message: error instanceof Error ? error.message : 'Account switch failed. Please try again.'
      })
    }
  }

  return {
    switchingTo,
    onSwitchAccount: switchAccount,
    onSwitchSettled: () => setSwitchingTo(null)
  }
}
