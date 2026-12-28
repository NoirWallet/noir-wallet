import { stageNearAddAccountChoice } from '@/infrastructure/chains/near/account-choice-session'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { nearAddedAccountPath } from '@/core/chains/near/mnemonic-create'
import { nearAccountChoicePath } from '@/core/chains/near/near-choice-entry'
import { defaultAddAccountNetworkFamilies } from '@/core/wallet/account-network-selection'
import { openSoftwareAccountForm } from '@/popup/components/account/AddSoftwareAccountForm'
import type { ZcashHistorySelection } from '@/core/wallet/zcash-history-selection'
import { AddAccountZcashHistoryContent } from '@/popup/components/account/AddAccountZcashHistoryContent'
import { useDialog } from '@/popup/hooks/useDialog'
import { openModal } from '@/popup/provider/ModalManager'
import { useNavigate } from '@/popup/provider/Router'
import { availableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import type { WalletAddAccountAction } from '@/services/account/account-list-model'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { useWalletStore } from '@/store/wallet-store'

export function useAddAccount() {
  const { t } = useTranslation()
  const { navigate, replace } = useNavigate()
  const { alert } = useDialog()
  const { wallets, currentNetwork } = useWalletStore()
  const [addingWalletId, setAddingWalletId] = useState<string | null>(null)

  const addSoftwareAccount = async (walletId: string) => {
    if (addingWalletId) return
    let accountCreated = false
    try {
      setAddingWalletId(walletId)
      const draft = await zcashWalletRuntimeClient.getSoftwareAccountDraft(walletId)
      const wallet = wallets.find(item => item.id === walletId)
      const network = currentNetwork === 'testnet' ? 'testnet' : 'mainnet'
      const selection = await openSoftwareAccountForm({
        network,
        derivationIndex: draft.derivationIndex,
        occupiedIndexes: draft.occupiedIndexes,
        defaultSelectedFamilies: defaultAddAccountNetworkFamilies({
          accounts: wallet?.accounts ?? [],
          network,
          availableFamilies: availableSoftwareAccountFamilies()
        })
      })
      if (!selection) return

      const { selectedNetworkFamilies } = selection
      let birthdayHeight: number | undefined
      if (selectedNetworkFamilies.includes('zcash')) {
        const inspection = await zcashWalletRuntimeClient.inspectNextAccountHistory(
          walletId,
          selection.derivationIndex
        )
        const history = await openModal<ZcashHistorySelection | undefined>({
          className: 'max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0',
          body: resolve => (
            <AddAccountZcashHistoryContent
              walletId={walletId}
              derivationIndex={selection.derivationIndex}
              priorUsageDetected={inspection.status === 'used'}
              inferredHeight={inspection.birthdayHeight}
              onConfirm={resolve}
            />
          )
        })
        if (!history) return
        birthdayHeight = history.height
      }

      if (selectedNetworkFamilies.includes('near')) {
        await stageNearAddAccountChoice({
          kind: 'add-account',
          walletId,
          derivationIndex: selection.derivationIndex,
          accountName: selection.accountName,
          selectedNetworkFamilies,
          ...(birthdayHeight === undefined ? {} : { birthdayHeight })
        })
        navigate(
          nearAccountChoicePath({
            kind: 'add-account',
            walletId,
            derivationIndex: selection.derivationIndex
          })
        )
        return
      }

      const added = await zcashWalletRuntimeClient.addAccount(walletId, {
        accountName: selection.accountName,
        expectedDerivationIndex: selection.derivationIndex,
        selectedNetworkFamilies,
        ...(birthdayHeight === undefined ? {} : { birthdayHeight })
      })
      accountCreated = true
      await zcashWalletRuntimeClient.switchAccount(walletId, added.accountId)
      replace(added.nearNamedAccount ? nearAddedAccountPath(walletId, added.accountId) : '/')
    } catch (e) {
      console.error('Failed to add account:', e)
      await alert({
        title: accountCreated ? t('account.switchFailed') : t('account.setupIncomplete'),
        message:
          e instanceof Error
            ? e.message
            : accountCreated
              ? t('account.selectionFailed')
              : t('account.setupFailed')
      })
    } finally {
      setAddingWalletId(null)
    }
  }

  const addAccount = (action: WalletAddAccountAction | null | undefined) => {
    if (!action) return
    void addSoftwareAccount(action.walletId)
  }

  return {
    addingWalletId,
    addAccount
  }
}
