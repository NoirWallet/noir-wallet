import { createNearWalletRuntimeError } from '@/core/chains/near'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import { NEAR_TRANSACTION_MONITOR_ALARM } from '@/core/transactions/monitor-alarms'
import type { BackgroundNearTransferController } from './near-transfer-controller'
import { runtimeFailure } from '@/background/runtime/response'
import { mapNearWalletRuntimeError } from './near-wallet-runtime-error'

interface TransferRequest {
  readonly transactionId: string
}

export function createNearTransferHandlers(
  getController: () => BackgroundNearTransferController | null
) {
  function handle<Message>(
    run: (controller: BackgroundNearTransferController, message: Message) => Promise<unknown>,
    { monitor = false } = {}
  ): MessageHandler<Message> {
    return (message, _sender, sendResponse) => {
      const controller = getController()
      if (!controller) {
        sendResponse(runtimeFailure(createNearWalletRuntimeError('unavailable')))
        return true
      }
      void run(controller, message)
        .then(result => {
          if (monitor) {
            void chrome.alarms.create(NEAR_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
          }
          sendResponse(result)
        })
        .catch(error => sendResponse(runtimeFailure(mapNearWalletRuntimeError(error))))
      return true
    }
  }

  return {
    'network/transfer|prepare|near': handle(
      (controller, message: { readonly intent: unknown; readonly nearIntentsBinding?: unknown }) =>
        controller.prepare(message.intent, message.nearIntentsBinding)
    ),
    'network/transfer|pending|near': handle((controller, message: TransferRequest) =>
      controller.getPendingApproval(message.transactionId)
    ),
    'network/transfer|approve|near': handle(
      (controller, message: TransferRequest & { readonly payloadFingerprint: string }) =>
        controller.approve(message.transactionId, message.payloadFingerprint),
      { monitor: true }
    ),
    'network/transfer|reject|near': handle((controller, message: TransferRequest) =>
      controller.reject(message.transactionId)
    ),
    'network/transfer|resume|near': handle(
      (controller, message: TransferRequest) => controller.resumeBroadcast(message.transactionId),
      { monitor: true }
    )
  } satisfies MessageHandlers
}
