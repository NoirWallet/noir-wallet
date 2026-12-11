import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { SwapTrustedMessageType } from '@/background/swap/message-types'
import {
  quoteHandle,
  respondRhea,
  type SwapMessageHandlerDeps
} from '@/background/swap/handlers/support'

type SubmissionMessageType = Extract<
  SwapTrustedMessageType,
  | 'swap/submission|record|'
  | 'swap/submission|report|'
  | 'swap/submission|status|'
  | 'swap/submission|discard|'
  | 'swap/submission|monitor|'
>

export function createSubmission(deps: SwapMessageHandlerDeps) {
  const { rhea } = deps
  return {
    'swap/submission|record|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/submission|record|',
        rhea.recordSubmission(quoteHandle(message), message.sourceHash as string),
        sendResponse,
        'result'
      )
    },
    'swap/submission|report|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/submission|report|',
        rhea.reportSubmission(quoteHandle(message)),
        sendResponse,
        'result'
      )
    },
    'swap/submission|status|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/submission|status|',
        rhea.getOrderStatus(quoteHandle(message)),
        sendResponse,
        'result'
      )
    },
    'swap/submission|discard|'(message, _sender, sendResponse) {
      return respondRhea(
        'swap/submission|discard|',
        rhea.discard(quoteHandle(message)),
        sendResponse,
        'success'
      )
    },
    'swap/submission|monitor|'(message, _sender, sendResponse) {
      const monitor = deps.rheaSwapTransactionMonitor
      if (!monitor) {
        sendResponse({ success: false, error: 'RHEA Swap monitor is unavailable' })
        return true
      }
      void monitor
        .add(message.transaction)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to start RHEA Swap monitor'
          })
        )
      return true
    }
  } satisfies Record<SubmissionMessageType, MessageHandler>
}

export const submissionRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'swap/submission',
    auth: 'session',
    action: 'record',
    chain: '',
    handler: 'swap/submission|record|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/submission',
    auth: 'session',
    action: 'report',
    chain: '',
    handler: 'swap/submission|report|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/submission',
    auth: 'session',
    action: 'status',
    chain: '',
    handler: 'swap/submission|status|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/submission',
    auth: 'session',
    action: 'discard',
    chain: '',
    handler: 'swap/submission|discard|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'swap/submission',
    auth: 'session',
    action: 'monitor',
    chain: '',
    handler: 'swap/submission|monitor|',
    parsed: true,
    keepPayloadAction: false
  }
]
