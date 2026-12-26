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
import { importedAccountPreferenceKeys } from '@/services/account/account-list-model'
import type { AccountRemovalPhase, FullDetailScope } from '../utils/scope'
import {
  buildRemovalConfirmDraft,
  readWalletRemovalInventory,
  removesEntireWallet,
  requiresBackupVerification,
  resolveRemovalExitPath
} from '../utils/removal'

export type RemovalConfirmView = {
  readonly title: string
  readonly message: string
  readonly catalogAccountIds: readonly string[]
  readonly removesWallet: boolean
}

export function useRemoval() {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { alert } = useDialog()
  const [phase, setPhase] = useState<AccountRemovalPhase>('idle')
  const [removeWalletOpen, setRemoveWalletOpen] = useState(false)
  const [removesLastWallet, setRemovesLastWallet] = useState(false)
  const [walletRemovalAccountIds, setWalletRemovalAccountIds] = useState<readonly string[] | null>(
    null
  )
  const [removeConfirm, setRemoveConfirm] = useState<RemovalConfirmView | null>(null)
  const removalInFlight = useRef(false)
  const removing = phase === 'removing'

  async function finishAccountRemoval(): Promise<void> {
    await rehydrateWalletStore()
    const hasRetainedWallet = useWalletStore.getState().wallets.length > 0
    const native = hasRetainedWallet ? false : await accountNetworksClient.hasWallet()
    replace(resolveRemovalExitPath(hasRetainedWallet, native))
  }

  function accountStillInStore(walletId: string, accountId: string): boolean {
    return Boolean(
      useWalletStore
        .getState()
        .wallets.find(item => item.id === walletId)
        ?.accounts.some(item => item.id === accountId)
    )
  }

  async function leaveFailedRemoval(
    scope: FullDetailScope,
    error: unknown,
    showAlert: boolean
  ): Promise<void> {
    removalInFlight.current = false
    setPhase('idle')
    setRemoveConfirm(null)
    setRemoveWalletOpen(false)
    await scope.refresh().catch(() => undefined)
    if (showAlert) {
      await alert({
        title: t('account.removeAccountFailed'),
        message: error instanceof Error ? error.message : t('account.accountNotRemoved')
      })
    }
    if (scope.retained && !accountStillInStore(scope.walletId, scope.accountId)) {
      replace('/account-list')
    }
  }

  function clearCatalogAccountPreferences(walletId: string, accountIds: readonly string[]) {
    const settings = useSettingsStore.getState()
    for (const catalogAccountId of accountIds) {
      const keys = importedAccountPreferenceKeys(walletId, catalogAccountId)
      for (const key of Object.values(keys)) {
        if (settings.importedAccountPreferences[key]) {
          settings.setImportedAccountPreference(key, false)
        }
      }
    }
  }

  function formatConfirmMessage(
    draft: ReturnType<typeof buildRemovalConfirmDraft>
  ): RemovalConfirmView {
    const lastWalletNotice = (append: boolean) =>
      append ? ` ${t('account.removeLastWalletNotice')}` : ''
    const message =
      draft.message.type === 'hardware'
        ? `${t('account.removeHardwareWarning', { name: draft.message.name })}${lastWalletNotice(
            draft.message.appendLastWalletNotice
          )}`
        : draft.message.type === 'account'
          ? t('account.removeAccountWarning', { name: draft.message.name })
          : `${t('account.removeImportedWarning', { name: draft.message.name })}${lastWalletNotice(
              draft.message.appendLastWalletNotice
            )}`
    return {
      title: t(draft.titleKey),
      message,
      catalogAccountIds: draft.catalogAccountIds,
      removesWallet: draft.removesWallet
    }
  }

  async function startRemoval(scope: FullDetailScope) {
    const removesWallet = removesEntireWallet(scope.wallet)
    let accountIds: readonly string[] | null = null
    let catalogWalletName = scope.catalogAccount?.walletDisplayName ?? scope.accountName
    let catalogRemovesLastWallet = false
    if (removesWallet) {
      try {
        const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
        const inventory = readWalletRemovalInventory({
          catalog,
          walletId: scope.walletId,
          accountId: scope.accountId
        })
        if (!inventory.ok) {
          throw new Error(t('account.inventoryUnavailable'))
        }
        catalogWalletName = inventory.catalogWalletName
        catalogRemovesLastWallet = inventory.removesLastWallet
        accountIds = inventory.accountIds
      } catch (error) {
        await scope.refresh().catch(() => undefined)
        await alert({
          title: t('account.removeWalletFailed'),
          message: error instanceof Error ? error.message : t('account.inventoryUnavailable')
        })
        return
      }
      if (!accountIds) return
      if (requiresBackupVerification(scope.wallet, scope.capabilities.isHardwareWallet)) {
        setRemovesLastWallet(catalogRemovesLastWallet)
        setWalletRemovalAccountIds(accountIds)
        setRemoveWalletOpen(true)
        return
      }
    }
    setRemoveConfirm(
      formatConfirmMessage(
        buildRemovalConfirmDraft({
          wallet: scope.wallet,
          isHardwareWallet: scope.capabilities.isHardwareWallet,
          accountName: scope.accountName,
          catalogWalletName,
          catalogRemovesLastWallet,
          accountId: scope.accountId,
          accountIds,
          removesWallet
        })
      )
    )
    setPhase('confirming')
  }

  async function executeConfirmedRemoval(scope: FullDetailScope) {
    if (!removeConfirm || removing || removalInFlight.current) return
    const catalogAccountIds = removeConfirm.catalogAccountIds
    removalInFlight.current = true
    setPhase('removing')
    try {
      if (removeConfirm.removesWallet) {
        await nativeHardwareWalletClient.removeWallet(scope.walletId, catalogAccountIds)
      } else {
        if (scope.capabilities.derivationIndex === undefined) {
          throw new Error(t('account.inventoryUnavailable'))
        }
        await zcashWalletRuntimeClient.removeAccount(
          scope.walletId,
          scope.accountId,
          scope.capabilities.derivationIndex
        )
      }
      if (!scope.wallet || removeConfirm.removesWallet) {
        clearCatalogAccountPreferences(scope.walletId, catalogAccountIds)
      }
      await finishAccountRemoval()
    } catch (error) {
      await leaveFailedRemoval(scope, error, true)
    }
  }

  async function removeVerifiedWallet(
    scope: FullDetailScope,
    verification: WalletBackupVerification
  ) {
    if (!walletRemovalAccountIds || removalInFlight.current) return
    removalInFlight.current = true
    setPhase('removing')
    try {
      await nativeHardwareWalletClient.removeWallet(
        scope.walletId,
        walletRemovalAccountIds,
        verification
      )
      clearCatalogAccountPreferences(scope.walletId, walletRemovalAccountIds)
      await finishAccountRemoval()
    } catch (error) {
      await leaveFailedRemoval(scope, error, false)
      throw error
    }
  }

  function closeWalletRemoval() {
    setRemoveWalletOpen(false)
    setWalletRemovalAccountIds(null)
    setRemovesLastWallet(false)
  }

  function cancelConfirm() {
    setRemoveConfirm(null)
    setPhase('idle')
  }

  function onWalletDialogOpenChange(open: boolean) {
    if (removing || removalInFlight.current) return
    setRemoveWalletOpen(open)
    if (!open) {
      setWalletRemovalAccountIds(null)
      setRemovesLastWallet(false)
    }
  }

  function onConfirmDialogOpenChange(open: boolean) {
    if (removing || removalInFlight.current || open) return
    setRemoveConfirm(null)
    setPhase('idle')
  }

  function onWalletBusyChange(busy: boolean) {
    if (busy) {
      setPhase('removing')
      return
    }
    if (!removalInFlight.current) setPhase('idle')
  }

  return {
    phase,
    removing,
    removalInFlight,
    removeWalletOpen,
    removesLastWallet,
    removeConfirm,
    startRemoval,
    executeConfirmedRemoval,
    removeVerifiedWallet,
    closeWalletRemoval,
    cancelConfirm,
    onWalletDialogOpenChange,
    onConfirmDialogOpenChange,
    onWalletBusyChange
  }
}
