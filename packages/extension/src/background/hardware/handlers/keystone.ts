import { runtimeFailure } from '@/background/runtime/response'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { hasExactRuntimeKeys, isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import {
  cancelKeystoneEvmSigning,
  getKeystoneEvmSigningRequest,
  submitKeystoneEvmSigningResponse
} from '@/background/hardware/keystone-evm-message-signing'

const REQUEST_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export function createKeystoneSigning(deps: { readonly isSigningInterrupted: () => boolean }) {
  const handle: MessageHandler = (message, sender, sendResponse) => {
    const { action, requestId, signatureCborBase64 } = message
    const tabId = sender.tab?.id
    const submitting = action === 'submit'
    const expectedKeys = submitting
      ? ['type', 'action', 'chain', 'requestId', 'signatureCborBase64']
      : ['type', 'action', 'chain', 'requestId']
    if (
      sender.frameId !== 0 ||
      typeof tabId !== 'number' ||
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') ||
      typeof requestId !== 'string' ||
      !REQUEST_ID.test(requestId) ||
      !hasExactRuntimeKeys(message, expectedKeys) ||
      (submitting && typeof signatureCborBase64 !== 'string')
    ) {
      sendResponse(runtimeFailure('Invalid Keystone signing request'))
      return true
    }
    if (deps.isSigningInterrupted()) {
      sendResponse(runtimeFailure('Keystone signing was interrupted. Review this action again.'))
      return true
    }
    const operation =
      action === 'get'
        ? getKeystoneEvmSigningRequest(requestId, tabId)
        : submitting && typeof signatureCborBase64 === 'string'
          ? submitKeystoneEvmSigningResponse(requestId, tabId, signatureCborBase64)
          : cancelKeystoneEvmSigning(requestId, tabId)
    void operation
      .then(result => sendResponse(result ?? true))
      .catch(error =>
        sendResponse(
          runtimeFailure(error instanceof Error ? error.message : 'Keystone signing failed')
        )
      )
    return true
  }
  return {
    'hardware/keystone|get|evm': handle,
    'hardware/keystone|submit|evm': handle,
    'hardware/keystone|cancel|evm': handle
  }
}

const keystoneRoute = (action: 'get' | 'submit' | 'cancel'): RuntimeRouteSpec => ({
  type: 'hardware/keystone',
  auth: 'none',
  action,
  chain: 'evm',
  handler: `hardware/keystone|${action}|evm`,
  parsed: false,
  keepPayloadAction: false
})

export const keystoneRoutes: readonly RuntimeRouteSpec[] = [
  keystoneRoute('get'),
  keystoneRoute('submit'),
  keystoneRoute('cancel')
]
