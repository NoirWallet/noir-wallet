import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import type { LedgerSigningMessageType } from '@/background/hardware/message-types'
import type { LedgerSigningMessageHandlerDeps } from '@/background/hardware/handlers/support'

type VendorMessageType = Extract<LedgerSigningMessageType, 'hardware/vendor|transfer|'>

export function createVendor(deps: LedgerSigningMessageHandlerDeps) {
  const { multichainRuntime } = deps
  return {
    'hardware/vendor|transfer|'(message, _sender, sendResponse) {
      const operation =
        message.family === 'evm'
          ? multichainRuntime.evmTransferRouter?.getExternalSigningRequest(message.transactionId)
          : message.family === 'bitcoin'
            ? multichainRuntime.bitcoinTransferController?.getExternalSigningRequest(
                message.transactionId
              )
            : undefined
      if (!operation) {
        sendResponse({ error: 'Hardware signing unavailable' })
        return true
      }
      void operation
        .then(result => sendResponse({ result: result?.vendor ?? 'keystone' }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Hardware signing unavailable'
          })
        )
      return true
    }
  } satisfies Record<VendorMessageType, MessageHandler>
}

export const vendorRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/vendor',
    auth: 'session',
    action: 'transfer',
    chain: '',
    handler: 'hardware/vendor|transfer|',
    parsed: true,
    keepPayloadAction: false
  }
]
