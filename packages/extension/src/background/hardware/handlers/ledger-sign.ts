import { runtimeFailure } from '@/background/runtime/response'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  cancelLedgerSigning,
  getLedgerSigningRequest,
  submitLedgerSigningResponse
} from '@/background/hardware/ledger-signing-coordinator'
import type { LedgerSigningMessageType } from '@/background/hardware/message-types'
import type { LedgerSigningMessageHandlerDeps } from '@/background/hardware/handlers/support'

type LedgerSignMessageType = Extract<
  LedgerSigningMessageType,
  'hardware/ledger-sign|get|' | 'hardware/ledger-sign|submit|' | 'hardware/ledger-sign|cancel|'
>

export function createLedgerSign(_deps: LedgerSigningMessageHandlerDeps) {
  const handleSigningRequest: MessageHandler = (message, sender, sendResponse) => {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')) {
      sendResponse(runtimeFailure('Unauthorized Ledger signing sender'))
      return true
    }
    const operation =
      message.action === 'get'
        ? getLedgerSigningRequest(message.requestId, sender.tab?.id)
        : message.action === 'submit'
          ? submitLedgerSigningResponse(message.requestId, message.response, sender.tab?.id)
          : getLedgerSigningRequest(message.requestId, sender.tab?.id).then(() =>
              cancelLedgerSigning(message.requestId)
            )
    void operation
      .then(result => sendResponse(result ?? true))
      .catch(error =>
        sendResponse(
          runtimeFailure(error instanceof Error ? error.message : 'Ledger signing failed')
        )
      )
    return true
  }
  return {
    'hardware/ledger-sign|get|': handleSigningRequest,
    'hardware/ledger-sign|submit|': handleSigningRequest,
    'hardware/ledger-sign|cancel|': handleSigningRequest
  } satisfies Record<LedgerSignMessageType, MessageHandler>
}

export const ledgerSignRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/ledger-sign',
    auth: 'session',
    action: 'get',
    chain: '',
    handler: 'hardware/ledger-sign|get|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'hardware/ledger-sign',
    auth: 'session',
    action: 'submit',
    chain: '',
    handler: 'hardware/ledger-sign|submit|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'hardware/ledger-sign',
    auth: 'session',
    action: 'cancel',
    chain: '',
    handler: 'hardware/ledger-sign|cancel|',
    parsed: true,
    keepPayloadAction: false
  }
]
