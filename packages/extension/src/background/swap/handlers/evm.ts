import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type EvmMessageType = Extract<SwapTrustedMessageType, 'swap/evm|plan|'>

export function createEvm(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/evm|plan|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/evm|plan|',
        rhea.readEvmPlan(quoteHandle(message)),
        sendResponse,
        'result'
      )
    }
  } satisfies Record<EvmMessageType, MessageHandler>
}

export const evmRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/evm',
    auth: 'session',
    action: 'plan',
    chain: '',
    handler: 'swap/evm|plan|',
    parsed: true,
    keepPayloadAction: false
  }
]
