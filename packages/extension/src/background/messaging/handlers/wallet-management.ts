import { backgroundServices } from '../../bootstrap/services'
import { scheduleMultichainRuntimeReload } from '../../bootstrap/multichain-runtime'
import { synchronizeCurrentSoftwareWalletNetworkMetadata } from '../../bootstrap/network-mode'
import { enqueueWalletSessionTransition } from '../../wallet/session-transitions'
import {
  finishReimportedAccountSwitch,
  handleImportPrivateKeyWallet as importPrivateKeyWallet,
  handleSwitchWalletAccount
} from '../../account/account-operations'
import { assertViewingKeyExportAvailable } from '../../settings/zero-indexer-runtime'
import {
  resolveEnabledPrivateKeyChainFamily,
  resolveEnabledPrivateKeyExportChainId,
  type EnabledPrivateKeyChainFamily
} from '../../bootstrap/feature-flags'
import { walletStorageRepository } from '../../bootstrap/context'
import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { type MnemonicWordCount } from '@/config/wallet'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { syncScheduler } from '../../sync/sync-scheduler'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { accountContextTransition } from '../../account/account-context-transition'
import { getWalletRemovalNearAck } from '../../chains/near/wallet-removal-near-ack'
import {
  addSoftwareWallet,
  generateAddWalletMnemonic,
  generatePrimaryWalletMnemonic,
  previewSoftwareWalletAddresses,
  provisionPrimarySoftwareWallet,
  softwareWalletAddressPreviewMessage
} from '../../wallet/software-wallet-provisioning'
import type { SoftwareWalletProvisioningMode } from '@/core/wallet/software-wallet-preview'
import {
  provisionKeystoneHardware,
  provisionLedgerHardware,
  provisionedLedgerAccountId
} from '../../hardware/wallet-provisioning'
import { exportPrivateKey, previewPrivateKeyWallet } from '../../wallet/private-key-wallet'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGenerateAddWalletMnemonic: RuntimeHandler = (message, _sender, sendResponse) => {
  enqueueWalletSessionTransition(() =>
    generateAddWalletMnemonic(message.wordCount as MnemonicWordCount)
  )
    .then(mnemonic => sendResponse({ success: true, mnemonic }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Recovery phrase generation failed'
      })
    )
  return true
}

const handleGeneratePrimaryWalletMnemonic: RuntimeHandler = (message, _sender, sendResponse) => {
  enqueueWalletSessionTransition(() =>
    generatePrimaryWalletMnemonic(
      message.wordCount as MnemonicWordCount,
      message.password as string
    )
  )
    .then(mnemonic => sendResponse({ success: true, mnemonic }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Recovery phrase generation failed'
      })
    )
  return true
}

const handleProvisionPrimarySoftwareWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  enqueueWalletSessionTransition(() =>
    accountContextTransition.runActiveOperation(() =>
      provisionPrimarySoftwareWallet(
        {
          mode: message.mode as SoftwareWalletProvisioningMode,
          mnemonic: message.mnemonic as string,
          password: message.password as string,
          accountName: message.accountName as string,
          ...(message.birthdayHeight === undefined
            ? {}
            : { birthdayHeight: message.birthdayHeight as number }),
          ...(message.selectedNetworkFamilies === undefined
            ? {}
            : {
                selectedNetworkFamilies: parseSelectedNetworkFamilies(
                  message.selectedNetworkFamilies
                )
              })
        },
        synchronizeCurrentSoftwareWalletNetworkMetadata
      )
    )
  )
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error => {
      console.warn(
        '[Background] Primary software Wallet provisioning failed:',
        error instanceof Error ? error.message : 'UnknownError'
      )
      sendResponse({ error: error instanceof Error ? error.message : 'Wallet setup failed' })
    })
  return true
}

const handleAddSoftwareWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  enqueueWalletSessionTransition(async () => {
    syncScheduler.pauseForTx()
    try {
      const { reimportedAccountId, ...result } = await accountContextTransition.runActiveOperation(
        () =>
          addSoftwareWallet(
            {
              mode: message.mode as SoftwareWalletProvisioningMode,
              mnemonic: message.mnemonic as string,
              accountName: message.accountName as string,
              ...(message.birthdayHeight === undefined
                ? {}
                : { birthdayHeight: message.birthdayHeight as number }),
              ...(message.selectedNetworkFamilies === undefined
                ? {}
                : {
                    selectedNetworkFamilies: parseSelectedNetworkFamilies(
                      message.selectedNetworkFamilies
                    )
                  })
            },
            synchronizeCurrentSoftwareWalletNetworkMetadata
          )
      )
      if (reimportedAccountId) {
        await finishReimportedAccountSwitch(result.walletId, reimportedAccountId)
        return result
      }
      const accountId = useWalletStore.getState().getWallet(result.walletId)?.accounts[0]?.id
      if (!accountId) throw new Error('Wallet setup produced no account')
      await handleSwitchWalletAccount(result.walletId, accountId)
      return result
    } finally {
      syncScheduler.resumeAfterTx()
    }
  })
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Wallet setup failed'
      })
    )
  return true
}

const handlePreviewSoftwareWalletAddresses: RuntimeHandler = (message, _sender, sendResponse) => {
  previewSoftwareWalletAddresses({
    mnemonic: message.mnemonic as string,
    selectedNetworkFamilies: parseSelectedNetworkFamilies(message.selectedNetworkFamilies)
  })
    .then(result =>
      sendResponse({
        success: true,
        ...softwareWalletAddressPreviewMessage(result)
      })
    )
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Address preview failed'
      })
    )
  return true
}

const handlePreviewPrivateKeyWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  let chainFamily: EnabledPrivateKeyChainFamily
  try {
    chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
  } catch (error) {
    sendResponse({
      error: error instanceof Error ? error.message : 'Private-key chain is disabled'
    })
    return true
  }
  previewPrivateKeyWallet({
    privateKey: message.privateKey as string,
    chainFamily
  })
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key preview failed'
      })
    )
  return true
}

const handleImportPrivateKeyWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  let chainFamily: EnabledPrivateKeyChainFamily
  try {
    chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
  } catch (error) {
    sendResponse({
      error: error instanceof Error ? error.message : 'Private-key chain is disabled'
    })
    return true
  }
  enqueueWalletSessionTransition(() =>
    accountContextTransition.runActiveOperation(() =>
      importPrivateKeyWallet({
        privateKey: message.privateKey as string,
        chainFamily,
        displayName: message.displayName as string
      })
    )
  )
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key Wallet import failed'
      })
    )
  return true
}

const handleExportZcashViewingKey: RuntimeHandler = (message, _sender, sendResponse) => {
  const { walletId, accountId, password } = message as {
    walletId: string
    accountId: string
    password: string
  }
  void accountContextTransition
    .runActiveOperation(async () => {
      assertViewingKeyExportAvailable()
      await rehydrateWalletStore()
      const result = await backgroundZcashWalletRuntime.exportViewingKey(
        walletId,
        accountId,
        password
      )
      assertViewingKeyExportAvailable()
      return result
    })
    .then(result => sendResponse({ result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Viewing key export failed'
      })
    )
  return true
}

const handleExportPrivateKey: RuntimeHandler = (message, _sender, sendResponse) => {
  let chainId: string
  try {
    chainId = resolveEnabledPrivateKeyExportChainId(message.chainId)
  } catch (error) {
    sendResponse({
      error: error instanceof Error ? error.message : 'Private-key chain is disabled'
    })
    return true
  }
  exportPrivateKey({
    walletId: message.walletId as string,
    accountId: message.accountId as string,
    chainId,
    password: message.password as string,
    ...(message.bitcoinAddressType === undefined
      ? {}
      : {
          bitcoinAddressType: message.bitcoinAddressType as
            | 'p2pkh'
            | 'p2sh-p2wpkh'
            | 'p2wpkh'
            | 'p2tr'
        })
  })
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Private-key export failed'
      })
    )
  return true
}

const handleProvisionKeystoneHardware: RuntimeHandler = (message, _sender, sendResponse) => {
  enqueueWalletSessionTransition(() =>
    accountContextTransition.runActiveOperation(() =>
      provisionKeystoneHardware({
        credential: message.credential,
        displayName: message.displayName,
        ...(message.password === undefined ? {} : { password: message.password }),
        ...(message.birthdayHeight === undefined ? {} : { birthdayHeight: message.birthdayHeight })
      })
    )
  )
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Hardware Wallet setup failed'
      })
    )
  return true
}

const handleProvisionLedgerHardware: RuntimeHandler = (message, sender, sendResponse) => {
  if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
    sendResponse({ error: 'Unauthorized Ledger setup sender' })
    return true
  }
  enqueueWalletSessionTransition(async () => {
    const previous = await readActiveStorageV2Snapshot(walletStorageRepository)
    const result = await accountContextTransition.runActiveOperation(() =>
      provisionLedgerHardware({
        credential: message.credential,
        displayName: message.displayName,
        ...(message.password === undefined ? {} : { password: message.password }),
        ...(message.existingKeyDomainId === undefined
          ? {}
          : { existingKeyDomainId: message.existingKeyDomainId }),
        ...(message.anchorProof === undefined ? {} : { anchorProof: message.anchorProof }),
        ...(message.birthdayHeight === undefined ? {} : { birthdayHeight: message.birthdayHeight })
      })
    )
    if (result.status !== 'already-committed') {
      const next = await readActiveStorageV2Snapshot(walletStorageRepository)
      if (!next) throw new Error('Ledger provisioning generation is missing')
      await handleSwitchWalletAccount(
        result.keyDomainId,
        provisionedLedgerAccountId({
          keyDomainId: result.keyDomainId,
          previous,
          next
        })
      )
    }
    return result
  })
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger setup failed'
      })
    )
  return true
}

const handleRenameWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .renameNativeWallet(message.walletId, message.displayName)
    .then(result => sendResponse({ success: true, result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Wallet rename failed'
      })
    )
  return true
}

const handleRemoveWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .removeWallet(message.walletId, message.accountIds, message.verification)
    .then(async wiped => {
      if (wiped) {
        await scheduleMultichainRuntimeReload(undefined, true, false).catch(() => {
          console.warn('[Multichain Runtime] Reload after wallet reset failed')
        })
      }
      sendResponse({ success: true })
    })
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Wallet cleanup failed'
      })
    )
  return true
}

const handleGetWalletBackupWordIndices: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundZcashWalletRuntime
    .getWalletBackupWordIndices(message.walletId)
    .then(wordIndices => sendResponse({ success: true, wordIndices }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Unable to verify backup' })
    )
  return true
}

const handleGetWalletRemovalNearAck: RuntimeHandler = (message, _sender, sendResponse) => {
  void getWalletRemovalNearAck(message.walletId, message.accountId)
    .then(ack => sendResponse({ success: true, status: ack.status }))
    // Failure text can include an account id. The page only receives the status.
    .catch(() => sendResponse({ success: true, status: 'unavailable' }))
  return true
}

const handleConfirmWalletBackup: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundZcashWalletRuntime
    .confirmWalletBackup(message.walletId, message.verification)
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Unable to verify backup' })
    )
  return true
}

const handleResetWalletData: RuntimeHandler = (_message, _sender, sendResponse) => {
  backgroundServices.walletCleanupCoordinator
    .reset()
    .then(async () => {
      await scheduleMultichainRuntimeReload(undefined, true, false).catch(() => {
        console.warn('[Multichain Runtime] Reload after wallet reset failed')
      })
      sendResponse({ success: true })
    })
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Wallet reset failed'
      })
    )
  return true
}

export const wallet_managementHandlers: RuntimeHandlerMap = {
  GENERATE_ADD_WALLET_MNEMONIC: handleGenerateAddWalletMnemonic,
  GENERATE_PRIMARY_WALLET_MNEMONIC: handleGeneratePrimaryWalletMnemonic,
  PROVISION_PRIMARY_SOFTWARE_WALLET: handleProvisionPrimarySoftwareWallet,
  ADD_SOFTWARE_WALLET: handleAddSoftwareWallet,
  PREVIEW_SOFTWARE_WALLET_ADDRESSES: handlePreviewSoftwareWalletAddresses,
  PREVIEW_PRIVATE_KEY_WALLET: handlePreviewPrivateKeyWallet,
  IMPORT_PRIVATE_KEY_WALLET: handleImportPrivateKeyWallet,
  EXPORT_ZCASH_VIEWING_KEY: handleExportZcashViewingKey,
  EXPORT_PRIVATE_KEY: handleExportPrivateKey,
  PROVISION_KEYSTONE_HARDWARE: handleProvisionKeystoneHardware,
  PROVISION_LEDGER_HARDWARE: handleProvisionLedgerHardware,
  RENAME_WALLET: handleRenameWallet,
  REMOVE_WALLET: handleRemoveWallet,
  GET_WALLET_BACKUP_WORD_INDICES: handleGetWalletBackupWordIndices,
  GET_WALLET_REMOVAL_NEAR_ACK: handleGetWalletRemovalNearAck,
  CONFIRM_WALLET_BACKUP: handleConfirmWalletBackup,
  RESET_WALLET_DATA: handleResetWalletData
}
