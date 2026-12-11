import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { hardwarePcztSignUrl, readHardwareSignTabId } from '@/lib/hardware-tab'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandler } from '@/background/message-dispatch'
import type { PcztSigningMessageType } from '@/background/hardware/message-types'
import {
  createHardwarePcztFlow,
  type HardwarePcztDependencies
} from '@/background/hardware/pczt-flow'

const UNAUTHORIZED_SENDER = 'Unauthorized hardware signing sender'

async function bindSigningTab(sender: chrome.runtime.MessageSender, requestId: string) {
  const tabId = sender.tab?.id
  const documentId = sender.documentId
  const url = hardwarePcztSignUrl(requestId)
  if (
    tabId === undefined ||
    tabId < 0 ||
    !documentId ||
    sender.frameId !== 0 ||
    (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active') ||
    sender.tab?.url !== url ||
    !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/sign', { tabId }) ||
    (sender.url?.includes('#') && sender.url !== url) ||
    (await readHardwareSignTabId(requestId)) !== tabId
  ) {
    throw new Error(UNAUTHORIZED_SENDER)
  }

  const assertCurrent = async () => {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.TAB],
      tabIds: [tabId],
      frameIds: [0],
      documentIds: [documentId],
      documentUrls: [url]
    })
    if (contexts.length !== 1) {
      throw new Error('Hardware signing tab was closed or navigated. Review this action again.')
    }
  }
  await assertCurrent()
  return assertCurrent
}

export function createPczt(dependencies: HardwarePcztDependencies) {
  const flow = createHardwarePcztFlow(dependencies)
  const fromSigningTab =
    <Message extends { requestId: string }>(
      operation: (message: Message, assertSigningTab: () => Promise<void>) => Promise<unknown>
    ): MessageHandler<Message> =>
    (message, sender, sendResponse) => {
      void bindSigningTab(sender, message.requestId)
        .then(assertSigningTab => operation(message, assertSigningTab))
        .then(sendResponse, error => {
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Hardware signing failed'
          })
        })
      return true
    }

  return {
    'hardware/pczt|build|': fromSigningTab(flow.build),
    'hardware/pczt|submit|': fromSigningTab(
      (message: { requestId: string; transactionId: string; signedPcztBase64: string }, tab) =>
        flow.submit({ ...message, vendor: 'keystone' }, tab)
    ),
    'hardware/pczt|ledger-signatures|': fromSigningTab(
      (message: { requestId: string; transactionId: string; signatures: unknown }, tab) =>
        flow.submit({ ...message, vendor: 'ledger' }, tab)
    )
  } satisfies Record<PcztSigningMessageType, MessageHandler>
}

export const pcztRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'hardware/pczt',
    auth: 'session',
    action: 'build',
    chain: '',
    handler: 'hardware/pczt|build|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'hardware/pczt',
    auth: 'session',
    action: 'submit',
    chain: '',
    handler: 'hardware/pczt|submit|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'hardware/pczt',
    auth: 'session',
    action: 'ledger-signatures',
    chain: '',
    handler: 'hardware/pczt|ledger-signatures|',
    parsed: true,
    keepPayloadAction: false
  }
]
