import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  fingerprint,
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type NearMessageType = Extract<
  SwapTrustedMessageType,
  | 'swap/near|prepare|'
  | 'swap/near|native-hold|'
  | 'swap/near|network-fee|'
  | 'swap/near|confirm|'
  | 'swap/near|cancel|'
>

export function createNear(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/near|prepare|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/near|prepare|',
        rhea.prepareNear(quoteHandle(message), message.binding),
        sendResponse,
        'result'
      )
    },
    'swap/near|native-hold|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/near|native-hold|',
        rhea.readNearNativeHold(quoteHandle(message), message.sender as string),
        sendResponse,
        'result'
      )
    },
    'swap/near|network-fee|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/near|network-fee|',
        rhea.readNearNetworkFee(quoteHandle(message), message.sender as string),
        sendResponse,
        'result'
      )
    },
    'swap/near|confirm|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/near|confirm|',
        rhea.confirmNear(quoteHandle(message), fingerprint(message)),
        sendResponse,
        'result'
      )
    },
    'swap/near|cancel|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/near|cancel|',
        rhea.cancelNear(quoteHandle(message)),
        sendResponse,
        'success'
      )
    }
  } satisfies Record<NearMessageType, MessageHandler>
}

export const nearRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/near',
    auth: 'session',
    action: 'prepare',
    chain: '',
    handler: 'swap/near|prepare|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/near',
    auth: 'session',
    action: 'native-hold',
    chain: '',
    handler: 'swap/near|native-hold|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/near',
    auth: 'session',
    action: 'network-fee',
    chain: '',
    handler: 'swap/near|network-fee|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/near',
    auth: 'session',
    action: 'confirm',
    chain: '',
    handler: 'swap/near|confirm|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/near',
    auth: 'session',
    action: 'cancel',
    chain: '',
    handler: 'swap/near|cancel|',
    parsed: true,
    keepPayloadAction: false
  }
]
