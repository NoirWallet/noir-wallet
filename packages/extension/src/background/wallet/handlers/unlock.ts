import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { SessionMessageHandlerDeps } from '@/background/wallet/session/handlers/support'

function cloneRuntimeResponse(response: unknown): unknown {
  if (response === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(response))
  } catch {
    return { error: 'Wallet background could not return this result' }
  }
}

function reply(sendResponse: (response: unknown) => void, response: unknown): void {
  try {
    sendResponse(cloneRuntimeResponse(response))
  } catch {
    // The popup disconnected before the reply was delivered.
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

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}
export function createUnlock(deps: SessionMessageHandlerDeps) {
  const { walletSessionLifecycle } = deps
  return {
    'wallet/unlock||'(message, _sender, sendResponse) {
      const pending = walletSessionLifecycle.unlockWallet(message.password).then(
        result => reply(sendResponse, result),
        error =>
          reply(sendResponse, {
            error: failureMessage(error, 'Unable to unlock wallet. Please try again.')
          })
      )
      retainServiceWorker(pending)
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const unlockRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/unlock',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/unlock||',
    parsed: true,
    keepPayloadAction: false
  }
]
