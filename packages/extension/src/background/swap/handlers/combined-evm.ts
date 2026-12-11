import { runtimeFailure } from '@/background/runtime/response'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { parseTransactionId } from '@/core/transactions/domain'
import { logger } from '@/lib/logger'
import { CombinedEvmSwapReviewError } from '@/services/swap/dispatch'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapSessionMessageType } from '@/background/swap/message-types'
import { isExtensionPage, type SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

type CombinedEvmMessageType = Extract<
  SwapSessionMessageType,
  'swap/combined-evm|start|' | 'swap/combined-evm|get|'
>

export function createCombinedEvm(deps: SwapMessageHandlerDeps) {
  return {
    'swap/combined-evm|start|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse(runtimeFailure('Unauthorized Swap sender'))
        return true
      }
      const operation = deps.multichainStartupReady
        .then(() => deps.getMultichainRuntimeReady())
        .then(() => deps.combinedEvmSwap.start(message.input))
      void operation.then(
        result => sendResponse(result),
        error => {
          const reason =
            error instanceof CombinedEvmSwapReviewError
              ? error.reason
              : deps.mapEvmWalletRuntimeError(error).code
          logger.warn(`[Swap] START_COMBINED_EVM_SWAP failed (${reason})`)
          sendResponse(runtimeFailure('Swap review is unavailable. Review the Swap again.'))
        }
      )
      return true
    },
    'swap/combined-evm|get|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse(runtimeFailure('Unauthorized Swap sender'))
        return true
      }
      const operation = deps.multichainStartupReady
        .then(() => deps.getMultichainRuntimeReady())
        .then(() => deps.combinedEvmSwap.get(parseTransactionId(message.transactionId)))
      void operation.then(
        result => sendResponse(result),
        () => sendResponse(runtimeFailure('Swap review is unavailable. Review the Swap again.'))
      )
      return true
    }
  } satisfies Record<CombinedEvmMessageType, MessageHandler>
}

export const combinedEvmRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/combined-evm',
    auth: 'session',
    action: 'start',
    chain: '',
    handler: 'swap/combined-evm|start|',
    parsed: false,
    keepPayloadAction: false
  },
  {
    type: 'swap/combined-evm',
    auth: 'session',
    action: 'get',
    chain: '',
    handler: 'swap/combined-evm|get|',
    parsed: false,
    keepPayloadAction: false
  }
]
