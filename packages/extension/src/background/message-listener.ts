import { isRuntimeRecord } from '@/lib/runtime-message-security'

type ChromeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0]
type RuntimeMessageListener = (...args: Parameters<ChromeMessageListener>) => boolean | void
type SendResponse = Parameters<RuntimeMessageListener>[2]

export interface MessageListenerDependencies {
  handleRuntimeMessage: RuntimeMessageListener
  isRuntimeReady: () => boolean
  waitUntilReady: () => Promise<unknown>
  reportInitializationFailure: (error: unknown) => void
}

// These are answered by another extension document, or intentionally ignored.
// Claiming them with `return true` before runtime startup leaves sendResponse
// uncalled and Chrome reports that the message channel closed.
const PASS_THROUGH_MESSAGE_TYPES = new Set([
  'platform/keyring/rpc',
  'platform/offscreen/ready',
  'account/assets/updated',
  'dapp/approval-result',
  'dapp/fee',
  'hardware/sign-result',
  'wallet/unlock-success',
  'wallet/clear-init',
  'wallet/reconcile'
])

// These handlers answer before network startup. swap/approval-signed returns
// false for the service worker so the side panel can reply on the same channel.
const EARLY_ROUTE_TYPES = new Set([
  'hardware/keystone',
  'swap/approval',
  'swap/approval-signed',
  'platform/update',
  'dapp/wallet-choice',
  'wallet/presence',
  'wallet/state'
])

function isPassThroughMessage(message: Record<string, unknown>): boolean {
  if (typeof message.type !== 'string') return false
  if (message.type === 'network/sync') {
    return message.action === 'abort-wallet' || message.action === 'clear-abort'
  }
  return PASS_THROUGH_MESSAGE_TYPES.has(message.type)
}

function cloneRuntimeResponse(response: unknown): unknown {
  if (response === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(response))
  } catch {
    return { error: 'Wallet background could not return this result' }
  }
}

function createSingleReply(sendResponse: SendResponse): {
  reply: SendResponse
  didRespond: () => boolean
} {
  let responded = false
  return {
    didRespond: () => responded,
    reply: response => {
      if (responded) return
      responded = true
      try {
        sendResponse(cloneRuntimeResponse(response))
      } catch {
        // The sender disconnected before the reply was delivered.
      }
    }
  }
}

function retainServiceWorker(until: Promise<unknown>): void {
  const beat = () => {
    void chrome.runtime.getPlatformInfo().catch(() => {})
  }
  beat()
  const timer = setInterval(beat, 4_000)
  void until.finally(() => clearInterval(timer))
}

export function createMessageListener(
  dependencies: MessageListenerDependencies
): RuntimeMessageListener {
  return (message: unknown, sender, sendResponse) => {
    if (isRuntimeRecord(message) && typeof message.type === 'string') {
      const forwardNow =
        EARLY_ROUTE_TYPES.has(message.type) ||
        (message.type === 'wallet/initialization' && message.includeZcashRecovery === true)
      if (forwardNow) {
        return dependencies.handleRuntimeMessage(message, sender, response => {
          try {
            sendResponse(cloneRuntimeResponse(response))
          } catch {
            // The sender disconnected before the reply was delivered.
          }
        })
      }
      if (!dependencies.isRuntimeReady() && isPassThroughMessage(message)) {
        return false
      }
    }
    if (dependencies.isRuntimeReady()) {
      try {
        return dependencies.handleRuntimeMessage(message, sender, response => {
          try {
            sendResponse(cloneRuntimeResponse(response))
          } catch {
            // The sender disconnected before the reply was delivered.
          }
        })
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to handle runtime message'
        })
        return true
      }
    }
    const { reply, didRespond } = createSingleReply(sendResponse)
    const pending = dependencies
      .waitUntilReady()
      .then(() => {
        const result = dependencies.handleRuntimeMessage(message, sender, reply)
        if (result !== true && !didRespond()) {
          reply({ error: 'Wallet background did not answer this request' })
        }
      })
      .catch(error => {
        dependencies.reportInitializationFailure(error)
        reply({
          error: 'Wallet network initialization failed',
          failure: 'network_initialization_failed'
        })
      })
    retainServiceWorker(pending)
    return true
  }
}
