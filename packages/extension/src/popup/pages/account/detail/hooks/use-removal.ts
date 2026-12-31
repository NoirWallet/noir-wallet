import { presentError } from '@/lib/errors'
import { useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'
import { useNavigate } from '@/popup/provider/Router'
import { useDialog } from '@/popup/hooks/useDialog'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import { nativeHardwareWalletClient } from '@/services/hardware/native-hardware-wallet-client'
import { importedAccountPreferenceKeys } from '@/core/wallet/imported-account-preferences'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import type { FullDetailScope } from './use-scope'
import { walletRemoval } from '../utils/removal'

type Removal =
  | ReturnType<typeof walletRemoval>
  | { kind: 'account'; title: string; message: string }

function clearCatalogAccountPreferences(walletId: string, accountIds: readonly string[]) {
  const settings = useSettingsStore.getState()
  for (const accountId of accountIds) {
    for (const key of Object.values(
      importedAccountPreferenceKeys(DEFAULT_NETWORK, walletId, accountId)
    )) {
      if (settings.importedAccountPreferences[key]) {
        settings.setImportedAccountPreference(key, false)
      }
    }
  }
}

export function useRemoval() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { alert } = useDialog()
  const [pending, setPending] = useState<Removal | null>(null)
  const [removing, setRemoving] = useState(false)
  const inFlight = useRef(false)

  async function startRemoval(scope: FullDetailScope) {
    if (scope.wallet && scope.wallet.accounts.length !== 1) {
      setPending({
        kind: 'account',
        title: t('account.removeAccount'),
        message: t('account.removeAccountWarning', { name: scope.accountName })
      })
      return
    }
    try {
      const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
      setPending(walletRemoval(scope, catalog, t))
    } catch (error) {
      await scope.refresh().catch(() => undefined)
      await alert({
        title: t('account.removeWalletFailed'),
        message: presentError(error, t, t('account.inventoryUnavailable'))
      })
    }
  }

  async function execute(scope: FullDetailScope, verification?: WalletBackupVerification) {
    if (!pending || inFlight.current) return
    if (pending.kind === 'verify' && !verification) return
    if (pending.kind !== 'verify' && (removing || verification)) return
    const { walletId, accountId, account } = scope
    inFlight.current = true
    setRemoving(true)
    try {
      if (pending.kind === 'account') {
        if (account?.derivationIndex === undefined)
          throw new Error(t('account.inventoryUnavailable'))
        await zcashWalletRuntimeClient.removeAccount(walletId, accountId, account.derivationIndex)
      } else {
        await nativeHardwareWalletClient.removeWallet(walletId, pending.accountIds, verification)
        clearCatalogAccountPreferences(walletId, pending.accountIds)
      }
      await rehydrateWalletStore()
      const hasWallet =
        useWalletStore.getState().wallets.length > 0 || (await accountNetworksClient.hasWallet())
      replace(hasWallet ? '/account-list' : '/onboarding')
    } catch (error) {
      inFlight.current = false
      setRemoving(false)
      setPending(null)
      await scope.refresh().catch(() => undefined)
      if (pending.kind !== 'verify') {
        await alert({
          title: t(
            pending.kind === 'account'
              ? 'account.removeAccountFailed'
              : 'account.removeWalletFailed'
          ),
          message: presentError(error, t, '')
        })
      }
      if (scope.wallet && !useWalletStore.getState().getAccount(walletId, accountId)) {
        replace('/account-list')
      }
      if (pending.kind === 'verify') throw error
    }
  }

  function cancel() {
    if (!removing && !inFlight.current) setPending(null)
  }

  function onBusyChange(busy: boolean) {
    if (!inFlight.current) setRemoving(busy)
  }

  return { pending, removing, startRemoval, execute, cancel, onBusyChange }
}
