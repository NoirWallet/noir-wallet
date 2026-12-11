import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from './bitcoin-transaction-monitor'
import type { BackgroundBitcoinTransferController } from './bitcoin-transfer-controller'
import { runtimeFailure } from '@/background/runtime/response'
import { mapBitcoinWalletRuntimeError } from './bitcoin-wallet-runtime-error'

interface PrepareTransferRequest {
  readonly intent: unknown
  readonly nearIntentsBinding?: unknown
  readonly feeTier?: unknown
  readonly bitcoinAddressType?: unknown
  readonly rheaSwapBinding?: unknown
}

interface TransferRequest {
  readonly transactionId: string
}

interface TransferApprovalRequest extends TransferRequest {
  readonly payloadFingerprint: string
}

export function createBitcoinTransferHandlers(
  getController: () => BackgroundBitcoinTransferController | null
) {
  function handle<Message>(
    run: (controller: BackgroundBitcoinTransferController, message: Message) => Promise<unknown>,
    { hardwareOnly = false, monitor = false } = {}
  ): MessageHandler<Message> {
    return (message, sender, sendResponse) => {
      const controller = getController()
      if (!controller) {
        sendResponse(runtimeFailure(createBitcoinWalletRuntimeError('unavailable')))
        return true
      }
      if (
        hardwareOnly &&
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/bitcoin-sign') &&
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')
      ) {
        sendResponse(runtimeFailure(createBitcoinWalletRuntimeError('invalid-request')))
        return true
      }
      void run(controller, message)
        .then(result => {
          if (monitor) {
            void chrome.alarms.create(BITCOIN_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
          }
          sendResponse(result)
        })
        .catch(error => sendResponse(runtimeFailure(mapBitcoinWalletRuntimeError(error))))
      return true
    }
  }

  return {
    'network/transfer|prepare|bitcoin': handle((controller, message: PrepareTransferRequest) =>
      controller.prepare(
        message.intent,
        message.nearIntentsBinding,
        message.feeTier,
        message.bitcoinAddressType,
        undefined,
        message.rheaSwapBinding
      )
    ),
    'network/transfer|pending|bitcoin': handle((controller, message: TransferRequest) =>
      controller.getPendingApproval(message.transactionId)
    ),
    'network/transfer|approve|bitcoin': handle(
      (controller, message: TransferApprovalRequest) =>
        controller.approve(message.transactionId, message.payloadFingerprint),
      { monitor: true }
    ),
    'network/transfer|keystone-sign|bitcoin': handle(
      (controller, message: TransferRequest) =>
        controller.getExternalSigningRequest(message.transactionId),
      { hardwareOnly: true }
    ),
    'network/transfer|keystone-submit|bitcoin': handle(
      (controller, message: TransferApprovalRequest & { readonly signedPsbtBase64: string }) =>
        controller.submitExternalSignature(
          message.transactionId,
          message.payloadFingerprint,
          message.signedPsbtBase64
        ),
      { hardwareOnly: true, monitor: true }
    ),
    'network/transfer|reject|bitcoin': handle((controller, message: TransferRequest) =>
      controller.reject(message.transactionId)
    ),
    'network/transfer|resume|bitcoin': handle(
      (controller, message: TransferRequest) => controller.resumeBroadcast(message.transactionId),
      { monitor: true }
    )
  } satisfies MessageHandlers
}
