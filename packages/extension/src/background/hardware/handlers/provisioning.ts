import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  provisionKeystoneHardware,
  provisionLedgerHardware
} from '@/background/credentials/hardware-wallet-provisioning'
import type { HardwareProvisioningMessageType } from '@/background/hardware/message-types'
import type { HardwareProvisioningMessageHandlerDeps } from '@/background/hardware/handlers/support'

type ProvisioningMessageType = Extract<
  HardwareProvisioningMessageType,
  'hardware/provisioning|keystone|' | 'hardware/provisioning|ledger|'
>

export function createProvisioning(deps: HardwareProvisioningMessageHandlerDeps) {
  const { walletSessionLifecycle } = deps
  return {
    'hardware/provisioning|keystone|'(message, _sender, sendResponse) {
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
    'hardware/provisioning|ledger|'(message, sender, sendResponse) {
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
  } satisfies Record<ProvisioningMessageType, MessageHandler>
}

export const provisioningRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/provisioning',
    auth: 'none',
    action: 'keystone',
    chain: '',
    handler: 'hardware/provisioning|keystone|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'hardware/provisioning',
    auth: 'none',
    action: 'ledger',
    chain: '',
    handler: 'hardware/provisioning|ledger|',
    parsed: true,
    keepPayloadAction: false
  }
]
