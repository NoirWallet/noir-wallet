import { handleDiagnosticLogMessage } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'

const handleLog: MessageHandler = (message, sender, sendResponse) =>
  handleDiagnosticLogMessage(
    message,
    sendResponse,
    () => getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'offscreen-document'
  )

export const diagnosticLogHandlers = {
  WORKER_LOG: handleLog,
  FORWARD_WALLET_LOG: handleLog,
  APPEND_DIAGNOSTIC_LOG: handleLog,
  EXPORT_DIAGNOSTIC_LOGS: handleLog
} satisfies MessageHandlers
