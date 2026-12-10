import { createSolanaWalletRuntimeError } from '@/core/chains/solana'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '@/core/transactions/monitor-alarms'
import type { BackgroundSolanaTransferController } from './solana-transfer-controller'
import { mapSolanaWalletRuntimeError } from './solana-wallet-runtime-error'

interface TransferRequest {
  readonly transactionId: string
}

export function createSolanaTransferHandlers(
  getController: () => BackgroundSolanaTransferController | null
) {
  function handle<Message>(
    run: (controller: BackgroundSolanaTransferController, message: Message) => Promise<unknown>,
    { monitor = false } = {}
  ): MessageHandler<Message> {
    return (message, _sender, sendResponse) => {
      const controller = getController()
      if (!controller) {
        sendResponse({ error: createSolanaWalletRuntimeError('unavailable') })
        return true
      }
      void run(controller, message)
        .then(result => {
          if (monitor) {
            void chrome.alarms.create(SOLANA_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
          }
          sendResponse({ result })
        })
        .catch(error => sendResponse({ error: mapSolanaWalletRuntimeError(error) }))
      return true
    }
  }

  return {
    PREPARE_SOLANA_TRANSFER: handle(
      (controller, message: { readonly intent: unknown; readonly nearIntentsBinding?: unknown }) =>
        controller.prepare(message.intent, message.nearIntentsBinding)
    ),
    GET_PENDING_SOLANA_TRANSFER: handle((controller, message: TransferRequest) =>
      controller.getPendingApproval(message.transactionId)
    ),
    APPROVE_SOLANA_TRANSFER: handle(
      (controller, message: TransferRequest & { readonly payloadFingerprint: string }) =>
        controller.approve(message.transactionId, message.payloadFingerprint),
      { monitor: true }
    ),
    REJECT_SOLANA_TRANSFER: handle((controller, message: TransferRequest) =>
      controller.reject(message.transactionId)
    ),
    RESUME_SOLANA_TRANSFER: handle(
      (controller, message: TransferRequest) => controller.resumeBroadcast(message.transactionId),
      { monitor: true }
    )
  } satisfies MessageHandlers
}
