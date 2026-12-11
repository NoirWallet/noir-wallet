import {
  type NymRelayReply,
  parseNymRelayRequest,
  NYM_PRIVATE_FETCH_MESSAGE
} from '@/core/nym/private-fetch-relay'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { forwardNymPrivateFetchToOffscreen } from '@/core/worker/client'
import type { MessageHandlers } from '../../../message-dispatch'

export function createNymPrivateFetchHandlers() {
  return {
    [NYM_PRIVATE_FETCH_MESSAGE](message, sender, sendResponse) {
      const reply = (value: NymRelayReply) => sendResponse(value)
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
        reply({ ok: false, error: 'Unauthorized private request sender' })
        return true
      }
      let request
      try {
        request = parseNymRelayRequest(message.request)
      } catch {
        reply({ ok: false, error: 'Invalid private request' })
        return true
      }
      void forwardNymPrivateFetchToOffscreen(request).then(
        response => reply({ ok: true, response }),
        error =>
          reply({
            ok: false,
            error: error instanceof Error ? error.message : 'Private network unavailable'
          })
      )
      return true
    }
  } satisfies MessageHandlers
}
