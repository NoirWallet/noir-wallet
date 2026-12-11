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
  'platform/log|worker|': handleLog,
  'platform/log|forward|': handleLog,
  'platform/diagnostic-log|append|': handleLog,
  'platform/diagnostic-log|export|': handleLog
} satisfies MessageHandlers
