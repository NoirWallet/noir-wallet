import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { NYM_PRIVATE_FETCH_MESSAGE } from '@/core/nym/private-fetch-relay'
import {
  getOwnExtensionSenderContext,
  isRuntimeRecord,
  isTrustedExtensionSender,
  isTrustedRuntimeMessageSender,
  parseTrustedExtensionRuntimeMessage
} from '@/lib/runtime-message-security'
type RuntimeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0]

export type MessageHandler<Message = Parameters<RuntimeMessageListener>[0]> = (
  message: Message,
  sender: chrome.runtime.MessageSender,
  sendResponse: Parameters<RuntimeMessageListener>[2]
) => boolean | void

export type MessageHandlers = Readonly<Record<string, MessageHandler>>

export interface BackgroundMessageGroups {
  readonly parsed: readonly MessageHandlers[]
  readonly handlerValidated: readonly MessageHandlers[]
}

export function createMessageDispatcher({
  parsedExtensionMessages,
  handlerValidatedExtensionMessages,
  ledgerSigningMessages,
  dappProviderMessages,
  isRestarting,
  prewarmNym
}: {
  parsedExtensionMessages: readonly MessageHandlers[]
  handlerValidatedExtensionMessages: readonly MessageHandlers[]
  ledgerSigningMessages: MessageHandlers
  dappProviderMessages: MessageHandlers
  isRestarting: () => boolean
  prewarmNym: () => void
}): MessageHandler {
  const registration = [
    ['parsedExtension', parsedExtensionMessages],
    ['handlerValidatedExtension', handlerValidatedExtensionMessages],
    ['ledgerSigning', [ledgerSigningMessages]],
    ['dappProvider', [dappProviderMessages]]
  ] as const
  type MessagePolicy = (typeof registration)[number][0]
  const handlers = new Map<string, { policy: MessagePolicy; handler: MessageHandler }>()
  for (const [policy, groups] of registration) {
    for (const group of groups) {
      for (const [type, handler] of Object.entries(group)) {
        const existing = handlers.get(type)
        if (existing) {
          throw new Error(`Duplicate runtime message: ${type} (${existing.policy} and ${policy})`)
        }
        handlers.set(type, { policy, handler })
      }
    }
  }

  return (message, sender, sendResponse) => {
    if (!isRuntimeRecord(message) || typeof message.type !== 'string') return false
    const type = message.type
    if (isRestarting() && !(type === 'network/settings' && message.action === 'mode')) {
      sendResponse({ error: 'Noir Wallet is restarting to apply the network change' })
      return true
    }
    const extensionId = chrome.runtime.id
    if (
      NYM_PRIVATE_BROADCAST.available &&
      getOwnExtensionSenderContext(sender, extensionId) === 'extension-page'
    ) {
      prewarmNym()
    }
    const { policy, handler } = handlers.get(type) ?? {}
    if (policy === 'dappProvider' && handler) return handler(message, sender, sendResponse)
    if (!isTrustedExtensionSender(sender, extensionId)) {
      if (type !== 'platform/worker/rpc') return false
      sendResponse({ error: 'Unauthorized Worker RPC sender' })
      return true
    }
    if (!handler) return false
    if (
      policy === 'handlerValidatedExtension' &&
      handler &&
      (type !== NYM_PRIVATE_FETCH_MESSAGE || NYM_PRIVATE_BROADCAST.available)
    ) {
      return handler(message, sender, sendResponse)
    }
    const isLedgerSigningMessage = policy === 'ledgerSigning'
    if (!isTrustedRuntimeMessageSender(type, sender, extensionId)) {
      sendResponse({
        error: isLedgerSigningMessage
          ? 'Unauthorized Ledger runtime sender'
          : 'Unauthorized runtime message sender'
      })
      return true
    }
    let parsed
    try {
      parsed = parseTrustedExtensionRuntimeMessage(message)
    } catch {
      sendResponse({
        error: isLedgerSigningMessage
          ? 'Invalid Ledger runtime message'
          : 'Invalid or unsupported runtime message'
      })
      return true
    }
    return policy === 'handlerValidatedExtension' ? false : handler(parsed, sender, sendResponse)
  }
}
