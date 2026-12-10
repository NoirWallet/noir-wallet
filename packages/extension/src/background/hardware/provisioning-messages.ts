import { accountContextTransition } from '../wallet/account-context-transition'
import {
  provisionKeystoneHardware,
  provisionLedgerHardware
} from '../wallet/credentials/hardware-wallet-provisioning'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandlers } from '../message-dispatch'
import type { WalletSessionLifecycle } from '../wallet/session-lifecycle'

export function createHardwareProvisioningHandlers({
  walletSessionLifecycle
}: {
  walletSessionLifecycle: Pick<WalletSessionLifecycle, 'runTransition'>
}) {
  return {
    PROVISION_KEYSTONE_HARDWARE(message, _sender, sendResponse) {
      walletSessionLifecycle
        .runTransition(() =>
          accountContextTransition.runActiveOperation(() =>
            provisionKeystoneHardware({
              credential: message.credential,
              displayName: message.displayName,
              ...(message.password === undefined ? {} : { password: message.password }),
              ...(message.birthdayHeight === undefined
                ? {}
                : { birthdayHeight: message.birthdayHeight })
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
    },
    PROVISION_LEDGER_HARDWARE(message, sender, sendResponse) {
      if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
        sendResponse({ error: 'Unauthorized Ledger setup sender' })
        return true
      }
      walletSessionLifecycle
        .runTransition(() =>
          accountContextTransition.runActiveOperation(() =>
            provisionLedgerHardware({
              credential: message.credential,
              displayName: message.displayName,
              ...(message.password === undefined ? {} : { password: message.password }),
              ...(message.existingKeyDomainId === undefined
                ? {}
                : { existingKeyDomainId: message.existingKeyDomainId }),
              ...(message.anchorProof === undefined ? {} : { anchorProof: message.anchorProof }),
              ...(message.birthdayHeight === undefined
                ? {}
                : { birthdayHeight: message.birthdayHeight })
            })
          )
        )
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Ledger setup failed'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}
