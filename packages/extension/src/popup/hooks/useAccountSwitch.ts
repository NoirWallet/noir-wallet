import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isWalletLockedError } from '@/lib/errors'
import type { SwitcherAccount } from '@/services/account/account-list-model'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import { useNavigate } from '../provider/Router'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { useDialog } from './useDialog'
import { synchronizeAccountContext } from './useActiveAccountNetworks'

export type AccountSwitchTarget = Pick<SwitcherAccount, 'walletId' | 'accountId' | 'name'>

type SwitchSelection = AccountSwitchTarget & { catalog: AccountNetworksCatalogView | null }

export interface AccountSwitchProps {
  readonly onSwitchAccount: (
    account: AccountSwitchTarget,
    catalog: AccountNetworksCatalogView | null
  ) => void
}

export function useAccountSwitch() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { alert } = useDialog()
  const latest = useRef<SwitchSelection | null>(null)
  const [switchingTo, setSwitchingTo] = useState<(SwitchSelection & { confirmed: boolean }) | null>(
    null
  )
  useEffect(
    () => () => {
      latest.current = null
    },
    []
  )

  const switchAccount: AccountSwitchProps['onSwitchAccount'] = async (
    { walletId, accountId, name },
    catalog
  ) => {
    const running = latest.current !== null
    latest.current = { walletId, accountId, name, catalog }
    setSwitchingTo({ ...latest.current, confirmed: false })
    replace('/')
    if (running) return

    while (latest.current) {
      const target: SwitchSelection = latest.current
      try {
        await synchronizeAccountContext(() =>
          zcashWalletRuntimeClient.switchAccount(target.walletId, target.accountId)
        )
        if (
          latest.current?.walletId !== target.walletId ||
          latest.current.accountId !== target.accountId
        )
          continue
        setSwitchingTo({ ...latest.current, confirmed: true })
      } catch (error) {
        const locked = isWalletLockedError(error)
        if (!latest.current || (latest.current !== target && !locked)) continue
        setSwitchingTo(null)
        if (locked) {
          replace('/unlock?redirect=%2F')
        } else {
          void alert({
            title: t('account.switchFailed'),
            message: error instanceof Error ? error.message : t('send.tryAgain')
          })
        }
      }
      latest.current = null
    }
  }

  return {
    switchingTo,
    onSwitchAccount: switchAccount,
    onSwitchSettled: () => setSwitchingTo(current => (current === switchingTo ? null : current))
  }
}
