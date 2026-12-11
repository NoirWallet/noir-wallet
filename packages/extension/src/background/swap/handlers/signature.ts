import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  fingerprint,
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type SignatureMessageType = Extract<
  SwapTrustedMessageType,
  | 'swap/signature|plan|evm'
  | 'swap/signature|prepare|evm'
  | 'swap/signature|confirm|evm'
  | 'swap/signature|cancel|evm'
>

export function createSignature(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/signature|plan|evm'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/signature|plan|evm',
        rhea.readEvmSignaturePlan(quoteHandle(message)),
        sendResponse,
        'result'
      )
    },
    'swap/signature|prepare|evm'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/signature|prepare|evm',
        rhea.prepareEvmSignature(quoteHandle(message), message.binding, message.executionMode),
        sendResponse,
        'result'
      )
    },
    'swap/signature|confirm|evm'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/signature|confirm|evm',
        rhea.confirmEvmSignature(quoteHandle(message), fingerprint(message)),
        sendResponse,
        'result'
      )
    },
    'swap/signature|cancel|evm'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/signature|cancel|evm',
        rhea.cancelEvmSignature(quoteHandle(message)),
        sendResponse,
        'success'
      )
    }
  } satisfies Record<SignatureMessageType, MessageHandler>
}

export const signatureRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/signature',
    auth: 'session',
    action: 'plan',
    chain: 'evm',
    handler: 'swap/signature|plan|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/signature',
    auth: 'session',
    action: 'prepare',
    chain: 'evm',
    handler: 'swap/signature|prepare|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/signature',
    auth: 'session',
    action: 'confirm',
    chain: 'evm',
    handler: 'swap/signature|confirm|evm',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/signature',
    auth: 'session',
    action: 'cancel',
    chain: 'evm',
    handler: 'swap/signature|cancel|evm',
    parsed: true,
    keepPayloadAction: false
  }
]
