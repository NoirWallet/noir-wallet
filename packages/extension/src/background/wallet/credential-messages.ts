import { accountContextTransition } from './account-context-transition'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialLifecycle } from './credentials/credential-lifecycle'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import {
  generateAddWalletMnemonic,
  generatePrimaryWalletMnemonic,
  provisionPrimarySoftwareWallet,
  type SoftwareWalletProvisioningMode,
  addSoftwareWallet,
  previewSoftwareWalletAddresses,
  softwareWalletAddressPreviewMessage
} from './credentials/software-wallet-provisioning'
import { type MnemonicWordCount } from '@/config/wallet'
import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import { syncScheduler } from './sync-scheduler'
import { previewPrivateKeyWallet, exportPrivateKey } from './credentials/private-key-wallet'
import type { MessageHandlers } from '../message-dispatch'
import type { createAccountSwitchHandlers } from './account-switch'
import type { createBackgroundWalletRuntime } from './background-wallet-runtime'
import type { WalletSessionLifecycle } from './session-lifecycle'

type Dependencies = Pick<
  ReturnType<typeof createAccountSwitchHandlers>,
  'finishReimportedAccountSwitch' | 'handleImportPrivateKeyWallet' | 'handleSwitchWalletAccount'
> &
  Pick<
    ReturnType<typeof createBackgroundWalletRuntime>,
    | 'assertViewingKeyExportAvailable'
    | 'resolveEnabledPrivateKeyChainFamily'
    | 'resolveEnabledPrivateKeyExportChainId'
  > & {
    synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
    walletSessionLifecycle: Pick<
      WalletSessionLifecycle,
      'runTransition' | 'resetAfterCredentialChange'
    >
  }

export function createWalletCredentialHandlers({
  assertViewingKeyExportAvailable,
  finishReimportedAccountSwitch,
  handleImportPrivateKeyWallet,
  handleSwitchWalletAccount,
  resolveEnabledPrivateKeyChainFamily,
  resolveEnabledPrivateKeyExportChainId,
  synchronizeCurrentSoftwareWalletNetworkMetadata,
  walletSessionLifecycle
}: Dependencies) {
  return {
    CHANGE_WALLET_PASSWORD(message, _sender, sendResponse) {
      void walletSessionLifecycle
        .runTransition(async () => {
          let credentialsChanged = false
          try {
            await accountContextTransition.runActiveOperation(async () => {
              await rehydrateWalletStore()
              await credentialLifecycle.changePassword(
                message.currentPassword,
                message.newPassword,
                () =>
                  backgroundZcashWalletRuntime.changePasswordAuthoritatively(
                    message.currentPassword,
                    message.newPassword
                  )
              )
              credentialsChanged = true
              await walletSessionLifecycle.resetAfterCredentialChange()
            })
            return { success: true }
          } catch (error) {
            const requiresLock =
              credentialsChanged ||
              (await credentialLifecycle.passwordChangeFailureRequiresLock().catch(() => true))
            if (requiresLock && !credentialsChanged) {
              await accountContextTransition
                .runActiveOperation(() => walletSessionLifecycle.resetAfterCredentialChange())
                .catch(() => {})
            }
            return {
              error: error instanceof Error ? error.message : 'Password change failed',
              requiresLock
            }
          }
        })
        .then(sendResponse)
      return true
    },
    GENERATE_ADD_WALLET_MNEMONIC(message, _sender, sendResponse) {
      walletSessionLifecycle
        .runTransition(() => generateAddWalletMnemonic(message.wordCount as MnemonicWordCount))
        .then(mnemonic => sendResponse({ success: true, mnemonic }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Recovery phrase generation failed'
          })
        )
      return true
    },
    GENERATE_PRIMARY_WALLET_MNEMONIC(message, _sender, sendResponse) {
      walletSessionLifecycle
        .runTransition(() =>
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
    },
    PROVISION_PRIMARY_SOFTWARE_WALLET(message, _sender, sendResponse) {
      walletSessionLifecycle
        .runTransition(async () => {
          const { reimportedAccountId, ...result } =
            await accountContextTransition.runActiveOperation(() =>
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
          if (reimportedAccountId) {
            await finishReimportedAccountSwitch(result.walletId, reimportedAccountId)
          }
          return result
        })
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error => {
          console.warn(
            '[Background] Primary software Wallet provisioning failed:',
            error instanceof Error ? error.message : 'UnknownError'
          )
          sendResponse({ error: error instanceof Error ? error.message : 'Wallet setup failed' })
        })
      return true
    },
    ADD_SOFTWARE_WALLET(message, _sender, sendResponse) {
      walletSessionLifecycle
        .runTransition(async () => {
          // Provisioning and activation share one pause: resuming between them can
          // start sync readiness work that the account switch then waits to stop.
          syncScheduler.pauseForTx()
          try {
            const { reimportedAccountId, ...result } =
              await accountContextTransition.runActiveOperation(() =>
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
    },
    PREVIEW_SOFTWARE_WALLET_ADDRESSES(message, _sender, sendResponse) {
      previewSoftwareWalletAddresses({
        mnemonic: message.mnemonic as string,
        selectedNetworkFamilies: parseSelectedNetworkFamilies(message.selectedNetworkFamilies)
      })
        .then(result =>
          sendResponse({ success: true, addresses: softwareWalletAddressPreviewMessage(result) })
        )
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Address preview failed'
          })
        )
      return true
    },
    PREVIEW_PRIVATE_KEY_WALLET(message, _sender, sendResponse) {
      let chainFamily: ReturnType<typeof resolveEnabledPrivateKeyChainFamily>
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
    },
    IMPORT_PRIVATE_KEY_WALLET(message, _sender, sendResponse) {
      let chainFamily: ReturnType<typeof resolveEnabledPrivateKeyChainFamily>
      try {
        chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key chain is disabled'
        })
        return true
      }
      walletSessionLifecycle
        .runTransition(() =>
          accountContextTransition.runActiveOperation(() =>
            handleImportPrivateKeyWallet({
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
    },
    EXPORT_ZCASH_VIEWING_KEY(message, _sender, sendResponse) {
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
    },
    EXPORT_PRIVATE_KEY(message, _sender, sendResponse) {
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
    },
    GET_ZCASH_SEED_PHRASE(message, _sender, sendResponse) {
      void rehydrateWalletStore()
        .then(() => backgroundZcashWalletRuntime.getSeedPhrase(message.password, message.walletId))
        .then(seedPhrase => sendResponse({ success: true, seedPhrase }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Failed to retrieve seed phrase'
          })
        )
      return true
    },
    GET_WALLET_BACKUP_WORD_INDICES(message, _sender, sendResponse) {
      void backgroundZcashWalletRuntime
        .getWalletBackupWordIndices(message.walletId)
        .then(wordIndices => sendResponse({ success: true, wordIndices }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to verify backup'
          })
        )
      return true
    },
    CONFIRM_WALLET_BACKUP(message, _sender, sendResponse) {
      void backgroundZcashWalletRuntime
        .confirmWalletBackup(message.walletId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to verify backup'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}
