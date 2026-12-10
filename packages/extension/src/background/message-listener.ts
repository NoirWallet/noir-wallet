import {
  getOwnExtensionSenderContext,
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender,
  isRuntimeRecord
} from '@/lib/runtime-message-security'
import { handleEvmWalletChoiceMessage } from './dapp/evm-wallet-choice'
import {
  cancelKeystoneEvmSigning,
  getKeystoneEvmSigningRequest,
  submitKeystoneEvmSigningResponse
} from './hardware/keystone-evm-message-signing'
import { refreshExtensionUpdateNotice } from './platform/extension-update'

type ChromeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0]
type RuntimeMessageListener = (...args: Parameters<ChromeMessageListener>) => boolean | void
type SendResponse = Parameters<RuntimeMessageListener>[2]

export interface MessageListenerDependencies {
  handleRuntimeMessage: RuntimeMessageListener
  isRuntimeReady: () => boolean
  waitUntilReady: () => Promise<unknown>
  isSigningInterrupted: () => boolean
  getExtensionId: () => string
  areExtensionUpdatesEnabled: () => boolean
  hasActiveWalletSet: () => Promise<boolean>
  sendLedgerSwapApprovalSigned: (message: {
    type: 'LEDGER_SWAP_APPROVAL_SIGNED'
    transactionId: string
    windowId: number
  }) => Promise<unknown>
  reportInitializationFailure: (error: unknown) => void
}

const deferUntilReady = Symbol('deferUntilReady')
type StartupMessageHandler = (
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse
) => ReturnType<RuntimeMessageListener> | typeof deferUntilReady

export function createMessageListener(
  dependencies: MessageListenerDependencies
): RuntimeMessageListener {
  const handleKeystoneSigning: StartupMessageHandler = (message, sender, sendResponse) => {
    const { type, requestId, signatureCborBase64 } = message
    const tabId = sender.tab?.id
    const submitting = type === 'SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE'
    const expectedKeys = submitting
      ? ['type', 'requestId', 'signatureCborBase64']
      : ['type', 'requestId']
    if (
      sender.frameId !== 0 ||
      typeof tabId !== 'number' ||
      !isOwnExtensionRouteSender(sender, dependencies.getExtensionId(), '/hardware/evm-sign') ||
      typeof requestId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId) ||
      !hasExactRuntimeKeys(message, expectedKeys) ||
      (submitting && typeof signatureCborBase64 !== 'string')
    ) {
      sendResponse({ error: 'Invalid Keystone signing request' })
      return true
    }
    if (dependencies.isSigningInterrupted()) {
      sendResponse({ error: 'Keystone signing was interrupted. Review this action again.' })
      return true
    }
    const operation =
      type === 'GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST'
        ? getKeystoneEvmSigningRequest(requestId, tabId)
        : submitting && typeof signatureCborBase64 === 'string'
          ? submitKeystoneEvmSigningResponse(requestId, tabId, signatureCborBase64)
          : cancelKeystoneEvmSigning(requestId, tabId)
    void operation
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Keystone signing failed' })
      )
    return true
  }

  const handleWalletChoice: StartupMessageHandler = (message, sender, sendResponse) =>
    handleEvmWalletChoiceMessage(message, sender, sendResponse) ? true : deferUntilReady

  const startupMessageHandlers = new Map<string, StartupMessageHandler>([
    ['GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST', handleKeystoneSigning],
    ['SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE', handleKeystoneSigning],
    ['CANCEL_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST', handleKeystoneSigning],
    [
      'LEDGER_SWAP_APPROVAL_SIGNED',
      (_message, sender, sendResponse) => {
        if (
          getOwnExtensionSenderContext(sender, dependencies.getExtensionId()) === 'service-worker'
        ) {
          return false
        }
        sendResponse({ error: 'Unauthorized Ledger continuation sender' })
        return true
      }
    ],
    [
      'CONTINUE_LEDGER_SWAP_IN_PANEL',
      (message, sender, sendResponse) => {
        const windowId = sender.tab?.windowId
        if (
          !hasExactRuntimeKeys(message, ['type', 'transactionId']) ||
          !isOwnExtensionRouteSender(
            sender,
            dependencies.getExtensionId(),
            '/hardware/ledger-sign'
          ) ||
          typeof windowId !== 'number' ||
          !Number.isInteger(windowId) ||
          typeof message.transactionId !== 'string' ||
          message.transactionId.length === 0 ||
          message.transactionId.length > 128 ||
          message.transactionId.trim() !== message.transactionId
        ) {
          sendResponse({ error: 'Unauthorized Ledger continuation sender' })
          return true
        }
        void dependencies
          .sendLedgerSwapApprovalSigned({
            type: 'LEDGER_SWAP_APPROVAL_SIGNED',
            transactionId: message.transactionId,
            windowId
          })
          .then(
            handled => sendResponse({ result: handled === true }),
            () => sendResponse({ result: false })
          )
        return true
      }
    ],
    [
      'REFRESH_EXTENSION_UPDATE',
      (message, sender, sendResponse) => {
        if (
          !dependencies.areExtensionUpdatesEnabled() ||
          !hasExactRuntimeKeys(message, ['type']) ||
          getOwnExtensionSenderContext(sender, dependencies.getExtensionId()) !== 'extension-page'
        ) {
          sendResponse({ success: false })
          return false
        }
        void refreshExtensionUpdateNotice().then(
          () => sendResponse({ success: true }),
          () => sendResponse({ success: false })
        )
        return true
      }
    ],
    ['GET_EVM_WALLET_PREFERENCE', handleWalletChoice],
    ['REQUEST_EVM_WALLET_CHOICE', handleWalletChoice],
    ['GET_EVM_WALLET_CHOICE', handleWalletChoice],
    ['RESOLVE_EVM_WALLET_CHOICE', handleWalletChoice],
    [
      'GET_WALLET_SESSION_STATE',
      (message, sender, sendResponse) =>
        dependencies.handleRuntimeMessage(message, sender, sendResponse)
    ],
    [
      'GET_BACKGROUND_INITIALIZATION_STATE',
      (message, sender, sendResponse) =>
        message.includeZcashRecovery === true
          ? dependencies.handleRuntimeMessage(message, sender, sendResponse)
          : deferUntilReady
    ],
    [
      'GET_ACTIVE_WALLET_PRESENCE',
      (_message, sender, sendResponse) => {
        if (
          getOwnExtensionSenderContext(sender, dependencies.getExtensionId()) !== 'extension-page'
        ) {
          sendResponse({ error: 'Unauthorized runtime message sender' })
          return true
        }
        void dependencies.hasActiveWalletSet().then(
          hasWallet => sendResponse({ hasWallet }),
          () => sendResponse({ error: 'Wallet status unavailable' })
        )
        return true
      }
    ]
  ])

  return (message: unknown, sender, sendResponse) => {
    if (isRuntimeRecord(message) && typeof message.type === 'string') {
      const handler = startupMessageHandlers.get(message.type)
      if (handler) {
        const result = handler(message, sender, sendResponse)
        if (result !== deferUntilReady) return result
      }
    }
    if (dependencies.isRuntimeReady()) {
      return dependencies.handleRuntimeMessage(message, sender, sendResponse)
    }
    void dependencies
      .waitUntilReady()
      .then(() => {
        dependencies.handleRuntimeMessage(message, sender, sendResponse)
      })
      .catch(error => {
        dependencies.reportInitializationFailure(error)
        sendResponse({
          error: 'Wallet network initialization failed',
          failure: 'network_initialization_failed'
        })
      })
    return true
  }
}
