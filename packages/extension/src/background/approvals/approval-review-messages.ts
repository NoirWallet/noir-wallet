import { getApprovalContext, estimateApprovalFee } from './approval-context'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandlers } from '../message-dispatch'

export function createApprovalReviewHandlers() {
  return {
    GET_PENDING_REQUEST(message, _sender, sendResponse) {
      getApprovalContext(message.requestId)
        .then(request => sendResponse({ request }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    },
    ESTIMATE_APPROVAL_FEE(message, sender, sendResponse) {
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
