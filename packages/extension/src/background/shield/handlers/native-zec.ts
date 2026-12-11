import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { PrepareNativeZecNearIntentsSwapInput } from '@/services/clients/near-intents/native-zec-swap'
import { readNativeZecNearIntentsSwapStatus } from '@/services/swap/dispatch'
import { useWalletStore } from '@/store/wallet-store'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  isExtensionPage,
  respondFunding,
  type ShieldMessageHandlerDeps
} from '@/background/shield/handlers/support'
import type { NativeZecIntentsMessageType } from '@/background/shield/message-types'

export function createNativeZecIntents(deps: ShieldMessageHandlerDeps) {
  return {
    'shield/native-zec|prepare|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
        return true
      }
      if (!deps.getCoordinator()) {
        sendResponse({ error: 'Confidential funding is unavailable in this network' })
        return true
      }
      return respondFunding(
        'shield/native-zec|prepare|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (!coordinator) throw new Error('Confidential funding is unavailable in this network')
          return coordinator.prepareNativeZecNearIntentsSwap(
            message.request as PrepareNativeZecNearIntentsSwapInput
          )
        }),
        sendResponse
      )
    },
    'shield/native-zec|get|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
        return true
      }
      if (!deps.getCoordinator()) {
        sendResponse({ error: 'Confidential funding is unavailable in this network' })
        return true
      }
      return respondFunding(
        'shield/native-zec|get|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (!coordinator) throw new Error('Confidential funding is unavailable in this network')
          return coordinator.getNativeZecNearIntentsSwap(message.quoteId as string)
        }),
        sendResponse
      )
    },
    'shield/native-zec|status|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
        return true
      }
      if (!deps.getCoordinator()) {
        sendResponse({ error: 'Confidential funding is unavailable in this network' })
        return true
      }
      return respondFunding(
        'shield/native-zec|status|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (!coordinator) throw new Error('Confidential funding is unavailable in this network')
          const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
          if (!currentWalletId || !currentAccountId) return null
          const review = await coordinator.getNativeZecNearIntentsSwap(message.quoteId as string)
          return readNativeZecNearIntentsSwapStatus(review.quoteBinding, {
            network: currentNetwork,
            walletId: currentWalletId,
            accountId: currentAccountId
          })
        }),
        sendResponse
      )
    },
    'shield/native-zec|cancel|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
        return true
      }
      if (!deps.getCoordinator()) {
        sendResponse({ error: 'Confidential funding is unavailable in this network' })
        return true
      }
      return respondFunding(
        'shield/native-zec|cancel|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (!coordinator) throw new Error('Confidential funding is unavailable in this network')
          return coordinator.cancelNativeZecNearIntentsSwap(message.quoteId as string)
        }),
        sendResponse
      )
    }
  } satisfies Record<NativeZecIntentsMessageType, MessageHandler>
}

export const nativeZecRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'shield/native-zec',
    auth: 'session',
    action: 'prepare',
    chain: '',
    handler: 'shield/native-zec|prepare|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/native-zec',
    auth: 'session',
    action: 'get',
    chain: '',
    handler: 'shield/native-zec|get|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/native-zec',
    auth: 'session',
    action: 'status',
    chain: '',
    handler: 'shield/native-zec|status|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/native-zec',
    auth: 'session',
    action: 'cancel',
    chain: '',
    handler: 'shield/native-zec|cancel|',
    parsed: true,
    keepPayloadAction: false
  }
]
