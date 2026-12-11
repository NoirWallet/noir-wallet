import { runtimeFailure } from '@/background/runtime/response'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { request } from '@/lib/runtime-request'
import {
  getOwnExtensionSenderContext,
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender
} from '@/lib/runtime-message-security'

export function createApproval(): Record<string, MessageHandler> {
  return {
    'swap/approval|continue|ledger'(message, sender, sendResponse) {
      const windowId = sender.tab?.windowId
      if (
        !hasExactRuntimeKeys(message, ['type', 'action', 'chain', 'transactionId']) ||
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
        typeof windowId !== 'number' ||
        !Number.isInteger(windowId) ||
        typeof message.transactionId !== 'string' ||
        message.transactionId.length === 0 ||
        message.transactionId.length > 128 ||
        message.transactionId.trim() !== message.transactionId
      ) {
        sendResponse(runtimeFailure('Unauthorized Ledger continuation sender'))
        return true
      }
      void request({
        type: 'swap/approval-signed',
        vendor: 'ledger',
        transactionId: message.transactionId,
        windowId
      }).then(
        handled => sendResponse(handled === true),
        () => sendResponse(false)
      )
      return true
    },
    'swap/approval-signed||'(_message, sender, sendResponse) {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'service-worker') {
        return false
      }
      sendResponse({ error: 'Unauthorized Ledger continuation sender' })
      return true
    }
  }
}

export const approvalRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/approval',
    auth: 'none',
    action: 'continue',
    chain: 'ledger',
    handler: 'swap/approval|continue|ledger',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/approval-signed',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'swap/approval-signed||',
    parsed: false,
    keepPayloadAction: false
  }
]
