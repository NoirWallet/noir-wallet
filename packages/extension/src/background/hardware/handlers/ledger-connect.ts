import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandler } from '@/background/message-dispatch'
import { readLedgerProvisioningCredential } from '@/background/hardware/ledger-signing-bridge'
import type { LedgerSigningMessageType } from '@/background/hardware/message-types'
import type { LedgerSigningMessageHandlerDeps } from '@/background/hardware/handlers/support'

type LedgerConnectMessageType = Extract<
  LedgerSigningMessageType,
  'hardware/ledger-connect|credential|'
>

export function createLedgerConnect(_deps: LedgerSigningMessageHandlerDeps) {
  return {
    'hardware/ledger-connect|credential|'(message, sender, sendResponse) {
      if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
        sendResponse({ error: 'Unauthorized Ledger setup sender' })
        return true
      }
      void readLedgerProvisioningCredential(message.walletId)
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Ledger Wallet unavailable'
          })
        )
      return true
    }
  } satisfies Record<LedgerConnectMessageType, MessageHandler>
}

export const ledgerConnectRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/ledger-connect',
    auth: 'none',
    action: 'credential',
    chain: '',
    handler: 'hardware/ledger-connect|credential|',
    parsed: true,
    keepPayloadAction: false
  }
]
