import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { type MnemonicWordCount } from '@/config/wallet'
import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import { useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { MessageHandler } from '@/background/message-dispatch'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import {
  addSoftwareWallet,
  generateAddWalletMnemonic,
  generatePrimaryWalletMnemonic,
  previewSoftwareWalletAddresses,
  provisionPrimarySoftwareWallet,
  softwareWalletAddressPreviewMessage,
  type SoftwareWalletProvisioningMode
} from '@/background/credentials/software-wallet-provisioning'
import type { CredentialMessageType } from '@/background/credentials/message-types'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

type SoftwareMessageType = Extract<
  CredentialMessageType,
  | 'credentials/software|add-mnemonic|'
  | 'credentials/software|primary-mnemonic|'
  | 'credentials/software|provision-primary|'
  | 'credentials/software|add|'
  | 'credentials/software|preview|'
>

export function createSoftware(deps: CredentialMessageHandlerDeps) {
  const {
    finishReimportedAccountSwitch,
    handleSwitchWalletAccount,
    synchronizeCurrentSoftwareWalletNetworkMetadata,
    walletSessionLifecycle
  } = deps
  return {
    'credentials/software|add-mnemonic|'(message, _sender, sendResponse) {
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
    'credentials/software|primary-mnemonic|'(message, _sender, sendResponse) {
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
    'credentials/software|provision-primary|'(message, _sender, sendResponse) {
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
    'credentials/software|add|'(message, _sender, sendResponse) {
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
    'credentials/software|preview|'(message, _sender, sendResponse) {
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
    }
  } satisfies Record<SoftwareMessageType, MessageHandler>
}

export const softwareRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'credentials/software',
    auth: 'none',
    action: 'add-mnemonic',
    chain: '',
    handler: 'credentials/software|add-mnemonic|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/software',
    auth: 'none',
    action: 'primary-mnemonic',
    chain: '',
    handler: 'credentials/software|primary-mnemonic|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/software',
    auth: 'none',
    action: 'provision-primary',
    chain: '',
    handler: 'credentials/software|provision-primary|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/software',
    auth: 'none',
    action: 'add',
    chain: '',
    handler: 'credentials/software|add|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/software',
    auth: 'none',
    action: 'preview',
    chain: '',
    handler: 'credentials/software|preview|',
    parsed: true,
    keepPayloadAction: false
  }
]
