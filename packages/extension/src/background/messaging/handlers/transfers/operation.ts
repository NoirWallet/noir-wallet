import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { senderIsRegisteredSigningHost } from '../../../hardware/signing-host'
import type { RuntimeHandler } from '../../types'

type TransferMessage = Parameters<RuntimeHandler>[0]
type SigningFamily = 'bitcoin' | 'evm'

function acceptsSigningSender(sender: chrome.runtime.MessageSender, family: SigningFamily) {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, `/hardware/${family}-sign`) ||
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
    senderIsRegisteredSigningHost(sender)
  )
}

export function transferHandlers<Controller>(
  current: () => Controller | null,
  createError: (reason: 'unavailable' | 'invalid-request') => unknown,
  mapError: (error: unknown, message: TransferMessage) => unknown,
  monitorAlarm: string
) {
  return (
      run: (
        controller: Controller,
        message: TransferMessage,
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
