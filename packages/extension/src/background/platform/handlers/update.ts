import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { refreshExtensionUpdateNotice } from '@/background/platform/extension-update'
import { getOwnExtensionSenderContext, hasExactRuntimeKeys } from '@/lib/runtime-message-security'

export function createExtensionUpdate(): Record<string, MessageHandler> {
  return {
    'platform/update|refresh|'(message, sender, sendResponse) {
      if (
        !__EXTENSION_UPDATES_ENABLED__ ||
        !hasExactRuntimeKeys(message, ['type', 'action']) ||
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page'
      ) {
        sendResponse({ success: false })
        return true
      }
      void refreshExtensionUpdateNotice().then(
        () => sendResponse({ success: true }),
        () => sendResponse({ success: false })
      )
      return true
    }
  }
}

export const updateRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'platform/update',
    auth: 'none',
    action: 'refresh',
    chain: '',
    handler: 'platform/update|refresh|',
    parsed: false,
    keepPayloadAction: false
  }
]
