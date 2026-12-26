import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { cancelDeviceInteractions } from '../../bootstrap/device-interactions'
import { synchronizeCurrentSoftwareWalletNetworkMetadata } from '../../bootstrap/network-mode'
import { handleAccountSwitched as applyAccountSwitched } from '../../wallet/session-transitions'
import {
  captureAccountSwitchCompletion,
  handleAddWalletAccount,
  handleGetSoftwareAccountDraft as readSoftwareAccountDraft,
  handleInspectNextZcashAccountHistory as inspectNextZcashAccountHistory,
  handlePreviewSoftwareAccountAddresses as previewSoftwareAccountAddresses,
  handleSwitchWalletAccount
} from '../../account/account-operations'
import { bitcoinFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { chainEndpointSettingsCoordinator } from '../../bootstrap/context'
import {
  parseSelectedChainIds,
  parseSelectedNetworkFamilies,
  resolveNetworkChanges
} from '@/core/wallet/account-network-selection'
import { setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { pendingRequestsManager } from '../../surface/pending-requests'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { waitForAccountDataHydration } from '@/store/account-data-store'
import { syncScheduler } from '../../sync/sync-scheduler'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { credentialSession } from '../../wallet/credential-session'
import { switchActiveAccountPersistently } from '../../account/account-switch'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { accountContextTransition } from '../../account/account-context-transition'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '../../chains/bitcoin/bitcoin-wallet-runtime-error'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGetBitcoinWalletIdentity: RuntimeHandler = (_message, _sender, sendResponse) => {
  if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
    sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
    return true
  }
  void backgroundState.bitcoinDAppHandler
    .getActiveWalletIdentity()
    .then(result => sendResponse({ result }))
    .catch(error => sendResponse({ error: mapBitcoinWalletRuntimeError(error) }))
  return true
}

const handleGetAdditionalReceiveTargets: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundState.additionalReceiveTargetsCoordinator
    .readActive({
      keyDomainId: parseKeyDomainId(message.walletId),
      accountId: parseAccountId(message.accountId)
    })
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn(
        '[Background] Receive targets request failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({ error: 'Receive targets unavailable' })
    })
  return true
}

const handleGetAccountNetworks: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundState.accountNetworksCoordinator
    .readCatalog({ deriveMissingAddresses: message.deriveMissingAddresses })
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn(
        '[Background] Account networks request failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({ error: 'Account networks unavailable' })
    })
  return true
}

const handleSetActiveBitcoinAddressType: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
    sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
    return true
  }
  void accountContextTransition
    .runActiveOperation(async () => {
      const result = await backgroundServices.balanceStore.setBitcoinAddressType({
        walletId: message.walletId,
        accountId: message.accountId,
        addressType: message.addressType
      })
      await backgroundState.bitcoinDAppHandler.notifyAccountsChanged()
      await backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged()
      await notifyBalanceChanged(
        { keyDomainId: message.walletId, accountId: message.accountId },
        'bitcoin'
      )
      return result
    })
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn(
        '[Background] Bitcoin account selection failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({ error: 'Bitcoin account selection failed' })
    })
  return true
}

const handleInspectNextZcashAccountHistory: RuntimeHandler = (message, _sender, sendResponse) => {
  inspectNextZcashAccountHistory(message.walletId, message.derivationIndex)
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to inspect Zcash account history'
      })
    )
  return true
}

const handleGetSoftwareAccountDraft: RuntimeHandler = (message, _sender, sendResponse) => {
  readSoftwareAccountDraft(message.walletId)
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to prepare a new account'
      })
    )
  return true
}

const handlePreviewSoftwareAccountAddresses: RuntimeHandler = (message, _sender, sendResponse) => {
  previewSoftwareAccountAddresses(message.walletId, message.family, message.indexes)
    .then(addresses => sendResponse({ success: true, addresses }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to preview account addresses'
      })
    )
  return true
}

const handleAddAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  accountContextTransition
    .runActiveOperation(() =>
      handleAddWalletAccount(message.walletId, message.accountName, {
        ...(message.birthdayHeight === undefined ? {} : { birthdayHeight: message.birthdayHeight }),
        ...(message.expectedDerivationIndex === undefined
          ? {}
          : { expectedDerivationIndex: message.expectedDerivationIndex })
      })
    )
    .then(result => {
      sendResponse({ success: true, ...result })
      // Inventory reconciliation advances the generation and invalidates active portfolio caches.
      void backgroundServices.balanceStore.refreshActive().catch(error => {
        console.warn(
          '[Portfolio] Account inventory refresh failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
      })
    })
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account setup failed'
      })
    )
  return true
}

const handleSetAccountNetworkSelection: RuntimeHandler = (message, _sender, sendResponse) => {
  const walletId = message.walletId as string
  const accountId = message.accountId as string
  accountContextTransition
    .runScopedMutation([{ walletId, accountId }], async () => {
      const families = parseSelectedNetworkFamilies(message.families)
      const selectedChainIds = parseSelectedChainIds(message.chainIds)
      const customEvmNetworks = resolveEvmNetworkCatalog(
        DEFAULT_NETWORK,
        await chainEndpointSettingsCoordinator.read()
      ).filter(network => network.source === 'custom')
      const availableChains = createBuildFeatureGatedChainRegistry(
        createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
      ).list()
      const selectedChains = selectedChainIds.map(chainId =>
        availableChains.find(chain => chain.id === chainId)
      )
      if (
        selectedChains.some(chain => !chain) ||
        selectedChains.some(chain => chain && !families.includes(chain.family)) ||
        families.some(family => !selectedChains.some(chain => chain?.family === family))
      ) {
        throw new Error('Selected chain is unavailable')
      }
      if (
        !families.every(family => isNewWalletFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__))
      ) {
        throw new Error('Selected network is unavailable')
      }
      await rehydrateWalletStore()
      const state = useWalletStore.getState()
      if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
        throw new Error('Active account changed. Review this action again.')
      }
      const wallet = state.getWallet(walletId)
      const account = wallet?.accounts.find(candidate => candidate.id === accountId)
      if (!account || (wallet?.keySource !== undefined && wallet.keySource !== 'software')) {
        throw new Error('Software wallet account is unavailable')
      }
      if (!(await credentialSession.hasUnlockSession())) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }

      const { added, removed, needsSoftwareMetadataSync } = resolveNetworkChanges(
        account,
        DEFAULT_NETWORK,
        families
      )
      const existingBirthday = account.networkBirthdayHeights?.[DEFAULT_NETWORK] ?? 0
      const zcashHistoryConfigured =
        existingBirthday > 0 || account.networkZcashHistoryConfigured?.[DEFAULT_NETWORK] === true
      const needsZcashBirthday = added.has('zcash') && !zcashHistoryConfigured
      if (message.birthdayHeight !== undefined && !needsZcashBirthday) {
        throw new Error('Zcash birthday height is only used when first enabling Zcash')
      }

      pendingRequestsManager.cancelContext(walletId, accountId)
      await cancelDeviceInteractions('Account network changed. Review this action again.')
      const zcashChanged = added.has('zcash') || removed.has('zcash')
      if (zcashChanged) syncScheduler.pauseForTx()
      try {
        if (zcashChanged) {
          if (!(await syncScheduler.quiesceWalletForMutation(walletId))) {
            throw new Error('Wallet sync did not stop before changing networks')
          }
        }
        const birthdayHeight = needsZcashBirthday
          ? message.birthdayHeight === undefined
            ? await backgroundZcashWalletRuntime.resolveNewZcashBirthdayHeight()
            : (message.birthdayHeight as number)
          : undefined
        if (selectedChainIds.some(chainId => chainId.startsWith('eip155:'))) {
          await credentialLifecycle.synchronizeEvmNetworkMetadata(
            await chainEndpointSettingsCoordinator.read()
          )
        }
        await setAccountNetworkSelection(
          walletId,
          accountId,
          DEFAULT_NETWORK,
          families,
          birthdayHeight,
          selectedChainIds
        )
        await rehydrateWalletStore()
        if (needsSoftwareMetadataSync) {
          await synchronizeCurrentSoftwareWalletNetworkMetadata()
        }
        if (removed.has('zcash')) syncScheduler.onZcashAccountUnavailable()
        if (added.has('zcash')) syncScheduler.onRequestSync()
        void applyAccountSwitched({ refreshPortfolio: false }).catch(error => {
          console.warn('[Background] Account network notification failed:', error)
        })
        void backgroundServices.balanceStore.refreshActive().catch(error => {
          console.warn('[Portfolio] Account network refresh failed:', error)
        })
        return { families }
      } finally {
        if (zcashChanged) syncScheduler.resumeAfterTx()
      }
    })
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to update account networks'
      })
    )
  return true
}

const handleSwitchAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  handleSwitchWalletAccount(message.walletId, message.accountId)
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account switch failed'
      })
    )
  return true
}

const handleRemoveAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .removeAccount(message.walletId, message.accountId, message.derivationIndex)
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account cleanup failed'
      })
    )
  return true
}

const handleRenameAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .renameAccount(message.walletId, message.accountId, message.displayName)
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account rename failed'
      })
    )
  return true
}

const handleSetAccountPinned: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .setAccountPinned(message.walletId, message.accountId, message.pinned)
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account preference update failed'
      })
    )
  return true
}

const handleSetAccountHidden: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .setAccountHidden(message.walletId, message.accountId, message.hidden)
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Account preference update failed'
      })
    )
  return true
}

const handleAccountSwitched: RuntimeHandler = (message, _sender, sendResponse) => {
  if (message.walletId && message.accountId) {
    pendingRequestsManager.cancelExceptContext(message.walletId, message.accountId)
  } else {
    pendingRequestsManager.cancelAll()
  }
  Promise.resolve()
    .then(async () => {
      if (!message.walletId || !message.accountId) return applyAccountSwitched()
      await accountContextTransition.invalidateExcept({
        walletId: message.walletId,
        accountId: message.accountId
      })
      await waitForAccountDataHydration()
      await switchActiveAccountPersistently(message.walletId, message.accountId)
      const assertCurrent = captureAccountSwitchCompletion(message.walletId, message.accountId)
      assertCurrent()
      await applyAccountSwitched()
      assertCurrent()
      syncScheduler.onAccountSwitched(message.walletId)
    })
    .then(() => sendResponse({ success: true }))
    .catch(error => sendResponse({ error: error.message }))
  return true
}

export const accountsHandlers: RuntimeHandlerMap = {
  GET_BITCOIN_WALLET_IDENTITY: handleGetBitcoinWalletIdentity,
  GET_ADDITIONAL_RECEIVE_TARGETS: handleGetAdditionalReceiveTargets,
  GET_ACCOUNT_NETWORKS: handleGetAccountNetworks,
  SET_ACTIVE_BITCOIN_ADDRESS_TYPE: handleSetActiveBitcoinAddressType,
  INSPECT_NEXT_ZCASH_ACCOUNT_HISTORY: handleInspectNextZcashAccountHistory,
  GET_SOFTWARE_ACCOUNT_DRAFT: handleGetSoftwareAccountDraft,
  PREVIEW_SOFTWARE_ACCOUNT_ADDRESSES: handlePreviewSoftwareAccountAddresses,
  ADD_ACCOUNT: handleAddAccount,
  SET_ACCOUNT_NETWORK_SELECTION: handleSetAccountNetworkSelection,
  SWITCH_ACCOUNT: handleSwitchAccount,
  REMOVE_ACCOUNT: handleRemoveAccount,
  RENAME_ACCOUNT: handleRenameAccount,
  SET_ACCOUNT_PINNED: handleSetAccountPinned,
  SET_ACCOUNT_HIDDEN: handleSetAccountHidden,
  ACCOUNT_SWITCHED: handleAccountSwitched
}
