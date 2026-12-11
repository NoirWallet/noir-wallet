import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { normalizeIntentsProgressEntry } from '@/lib/intents-progress'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapSessionMessageType } from '@/background/swap/message-types'
import { isExtensionPage, type SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

type IntentsProgressMessageType = Extract<
  SwapSessionMessageType,
  'swap/intents|register|' | 'swap/intents|get|'
>

export function createIntentsProgress(deps: SwapMessageHandlerDeps) {
  return {
    'swap/intents|register|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ success: false, error: 'Unauthorized Intents progress request' })
        return true
      }
      const progress = normalizeIntentsProgressEntry(message.progress)
      if (!progress || !isRuntimeRecord(message.progress)) {
        sendResponse({ success: false, error: 'Invalid Intents progress' })
        return true
      }
      const { walletId, accountId } = message.progress
      void deps.intentsProgress
        .addTransaction({
          ...progress,
          ...(typeof walletId === 'string' ? { walletId } : {}),
          ...(typeof accountId === 'string' ? { accountId } : {})
        })
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to save Intents progress'
          })
        )
      return true
    },
    'swap/intents|get|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ success: false, error: 'Unauthorized Intents progress request' })
        return true
      }
      if (typeof message.accountKey !== 'string' || !message.accountKey) {
        sendResponse({ success: false, error: 'Invalid Intents progress account' })
        return true
      }
      void deps.intentsProgress
        .getProgress(message.accountKey)
        .then(progress => sendResponse({ success: true, progress }))
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to load Intents progress'
          })
        )
      return true
    }
  } satisfies Record<IntentsProgressMessageType, MessageHandler>
}

export const intentsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/intents',
    auth: 'session',
    action: 'register',
    chain: '',
    handler: 'swap/intents|register|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/intents',
    auth: 'session',
    action: 'get',
    chain: '',
    handler: 'swap/intents|get|',
    parsed: false,
    keepPayloadAction: false
  }
]
