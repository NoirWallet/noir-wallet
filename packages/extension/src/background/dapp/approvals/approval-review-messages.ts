import { runtimeFailure } from '@/background/runtime/response'
import { getApprovalContext, estimateApprovalFee } from './approval-context'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandlers } from '../../message-dispatch'

export function createApprovalReviewHandlers() {
  return {
    'dapp/approvals|pending|'(message, _sender, sendResponse) {
      getApprovalContext(message.requestId)
        .then(request => sendResponse(request))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error ? error.message : 'Unable to load this approval request.'
            )
          )
        )
      return true
    },
    'dapp/approvals|estimate-fee|'(message, sender, sendResponse) {
      if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval')) {
        sendResponse({ error: 'Unauthorized approval fee request' })
        return true
      }
      estimateApprovalFee(message.requestId, {
        marginalFeeZats: message.marginalFeeZats,
        feeQuoteId: message.feeQuoteId,
        feeTier: message.feeTier
      })
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ error: error.message }))
      return true
    }
  } satisfies MessageHandlers
}
