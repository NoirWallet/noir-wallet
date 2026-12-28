import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { transferMessages, type TransferMessage } from '@/core/chains/transfer-messages'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { runWithSigningHost, senderIsRegisteredSigningHost } from '../../../hardware/signing-host'
import type { RuntimeHandler } from '../../types'

type RuntimeMessage = Parameters<RuntimeHandler>[0]
type SigningFamily = 'bitcoin' | 'evm'
type TransferError = (reason: 'unavailable' | 'invalid-request') => unknown
type MapTransferError = (error: unknown, message: RuntimeMessage) => unknown

type PendingTransferMessage = { transactionId: string }
type ApproveTransferMessage = PendingTransferMessage & { payloadFingerprint: string }
type TransferController = {
  getPendingApproval(transactionId: string): Promise<unknown>
  reject(transactionId: string): Promise<unknown>
}
type TrustedTransfer = {
  approve(transactionId: string, payloadFingerprint: string): Promise<unknown>
  resume(transactionId: string): Promise<unknown>
}
type TransferHandlerMap<Family extends AdapterFamily> = Record<
  TransferMessage<Family>,
  RuntimeHandler
>

function acceptsSigningSender(sender: chrome.runtime.MessageSender, family: SigningFamily) {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, `/hardware/${family}-sign`) ||
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
    senderIsRegisteredSigningHost(sender)
  )
}

function transferHandlers<Controller>(
  current: () => Controller | null,
  createError: TransferError,
  mapError: MapTransferError,
  monitorAlarm: string
) {
  return (
      run: (
        controller: Controller,
        message: RuntimeMessage,
        sender: chrome.runtime.MessageSender
      ) => Promise<unknown>,
      options: { monitor?: boolean; signing?: SigningFamily } = {}
    ): RuntimeHandler =>
    (message, sender, sendResponse) => {
      const controller = current()
      if (!controller) {
        sendResponse({ error: createError('unavailable') })
        return true
      }
      const { signing, monitor } = options
      if (signing && !acceptsSigningSender(sender, signing)) {
        sendResponse({ error: createError('invalid-request') })
        return true
      }
      void run(controller, message, sender)
        .then(result => {
          if (monitor) void chrome.alarms.create(monitorAlarm, { when: Date.now() + 100 })
          if (monitor && signing) {
            void chrome.runtime
              .sendMessage({
                type: 'LEDGER_DURABLE_SIGNING_COMPLETED',
                family: signing,
                transactionId: message.transactionId
              })
              .catch(() => {})
          }
          sendResponse({ result })
        })
        .catch(error => sendResponse({ error: mapError(error, message) }))
      return true
    }
}

export function registerTransferHandlers<
  Family extends AdapterFamily,
  Controller extends TransferController,
  PrepareMessage extends { intent: unknown }
>(options: {
  family: Family
  current: () => Controller | null
  bindTransaction: (family: NoInfer<Family>, controller: NoInfer<Controller>) => TrustedTransfer
  prepare: (controller: NoInfer<Controller>, message: PrepareMessage) => Promise<unknown>
  createError: TransferError
  mapError: MapTransferError
  monitorAlarm: string
  approvalSigningHost?: boolean
}) {
  const { family, current, bindTransaction, prepare, createError, mapError, monitorAlarm } = options
  const transfer = transferHandlers(current, createError, mapError, monitorAlarm)
  const routes = transferMessages(family)
  const handlers = {
    [routes.prepare]: transfer(prepare),
    [routes.pending]: transfer((controller, message: PendingTransferMessage) =>
      controller.getPendingApproval(message.transactionId)
    ),
    [routes.approve]: transfer(
      (controller, message: ApproveTransferMessage, sender) => {
        const approve = () =>
          bindTransaction(family, controller).approve(
            message.transactionId,
            message.payloadFingerprint
          )
        return options.approvalSigningHost ? runWithSigningHost(sender, approve) : approve()
      },
      { monitor: true }
    ),
    [routes.reject]: transfer((controller, message: PendingTransferMessage) =>
      controller.reject(message.transactionId)
    ),
    [routes.resume]: transfer(
      (controller, message: PendingTransferMessage) =>
        bindTransaction(family, controller).resume(message.transactionId),
      { monitor: true }
    )
  } as TransferHandlerMap<Family>
  return { handlers, transfer }
}
