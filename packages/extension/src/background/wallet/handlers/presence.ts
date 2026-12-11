import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'

export function createPresence(deps: { readonly hasActiveWalletSet: () => Promise<boolean> }) {
  return {
    'wallet/presence||'(_message, sender, sendResponse) {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
        sendResponse({ error: 'Unauthorized runtime message sender' })
        return true
      }
      void deps.hasActiveWalletSet().then(
        hasWallet => sendResponse({ hasWallet }),
        () => sendResponse({ error: 'Wallet status unavailable' })
      )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const presenceRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'wallet/presence',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'wallet/presence||',
    parsed: false,
    keepPayloadAction: false
  }
]
