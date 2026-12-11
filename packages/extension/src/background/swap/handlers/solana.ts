import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  fingerprint,
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type SolanaMessageType = Extract<
  SwapTrustedMessageType,
  'swap/solana|prepare|' | 'swap/solana|confirm|' | 'swap/solana|cancel|'
>

export function createSolana(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/solana|prepare|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/solana|prepare|',
        rhea.prepareSolana(quoteHandle(message), message.binding),
        sendResponse,
        'result'
      )
    },
    'swap/solana|confirm|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/solana|confirm|',
        rhea.confirmSolana(quoteHandle(message), fingerprint(message)),
        sendResponse,
        'result'
      )
    },
    'swap/solana|cancel|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/solana|cancel|',
        rhea.cancelSolana(quoteHandle(message)),
        sendResponse,
        'success'
      )
    }
  } satisfies Record<SolanaMessageType, MessageHandler>
}

export const solanaRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/solana',
    auth: 'session',
    action: 'prepare',
    chain: '',
    handler: 'swap/solana|prepare|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/solana',
    auth: 'session',
    action: 'confirm',
    chain: '',
    handler: 'swap/solana|confirm|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/solana',
    auth: 'session',
    action: 'cancel',
    chain: '',
    handler: 'swap/solana|cancel|',
    parsed: true,
    keepPayloadAction: false
  }
]
