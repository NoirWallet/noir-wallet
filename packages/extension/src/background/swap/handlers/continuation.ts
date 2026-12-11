import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapSessionMessageType } from '@/background/swap/message-types'
import {
  isExtensionPage,
  respondResult,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type ContinuationMessageType = Extract<
  SwapSessionMessageType,
  | 'swap/continuation|save|'
  | 'swap/continuation|get|'
  | 'swap/continuation|continue|'
  | 'swap/continuation|clear|'
>

export function createContinuation(deps: SwapMessageHandlerDeps) {
  const { continuation } = deps
  return {
    'swap/continuation|save|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized Swap continuation sender' })
        return true
      }
      return respondResult(
        continuation.save(message.input),
        sendResponse,
        'Swap continuation failed'
      )
    },
    'swap/continuation|get|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized Swap continuation sender' })
        return true
      }
      const transactionId = message.transactionId
      const operation =
        typeof transactionId === 'string'
          ? continuation.get(transactionId)
          : Promise.reject(new Error('Invalid transaction ID'))
      return respondResult(operation, sendResponse, 'Swap continuation failed')
    },
    'swap/continuation|continue|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized Swap continuation sender' })
        return true
      }
      const transactionId = message.transactionId
      const operation =
        typeof transactionId === 'string'
          ? continuation.continue(transactionId)
          : Promise.reject(new Error('Invalid transaction ID'))
      return respondResult(operation, sendResponse, 'Swap continuation failed')
    },
    'swap/continuation|clear|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized Swap continuation sender' })
        return true
      }
      const transactionId = message.transactionId
      const operation =
        typeof transactionId === 'string'
          ? continuation.clear(transactionId).then(() => true)
          : Promise.reject(new Error('Invalid transaction ID'))
      return respondResult(operation, sendResponse, 'Swap continuation failed')
    }
  } satisfies Record<ContinuationMessageType, MessageHandler>
}

export const continuationRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/continuation',
    auth: 'session',
    action: 'save',
    chain: '',
    handler: 'swap/continuation|save|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/continuation',
    auth: 'session',
    action: 'get',
    chain: '',
    handler: 'swap/continuation|get|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/continuation',
    auth: 'session',
    action: 'continue',
    chain: '',
    handler: 'swap/continuation|continue|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/continuation',
    auth: 'session',
    action: 'clear',
    chain: '',
    handler: 'swap/continuation|clear|',
    parsed: false,
    keepPayloadAction: false
  }
]
