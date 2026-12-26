import { backgroundState } from '../../../bootstrap/runtime-state'
import { NEAR_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { createNearWalletRuntimeError } from '@/core/chains/near'
import { mapNearWalletRuntimeError } from '../../../chains/near/near-wallet-runtime-error'
import { runWithSigningHost } from '../../../hardware/signing-host'

import type { RuntimeHandler, RuntimeHandlerMap, RuntimeSendResponse } from '../../types'

function requireNearController(sendResponse: RuntimeSendResponse) {
  if (!backgroundState.nearTransferController) {
    sendResponse({ error: createNearWalletRuntimeError('unavailable') })
    return null
  }
  return backgroundState.nearTransferController
}

function respondWithNearOperation(
  message: { type: string },
  sendResponse: RuntimeSendResponse,
  operation: Promise<unknown>
) {
  void operation
    .then(result => {
      if (
        [
          'APPROVE_NEAR_TRANSFER',
          'SUBMIT_KEYSTONE_NEAR_SIGNATURE',
          'RESUME_NEAR_TRANSFER'
        ].includes(message.type)
      ) {
        void chrome.alarms.create(NEAR_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
      }
      sendResponse({ result })
    })
    .catch(error => {
      console.log('handleRuntimeMessage Error: %o', error)
      return sendResponse({ error: mapNearWalletRuntimeError(error) })
    })
}

const handlePrepareNearTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const nearController = requireNearController(sendResponse)
  if (!nearController) return true
  respondWithNearOperation(
    message,
    sendResponse,
    nearController.prepare(message.intent, message.nearIntentsBinding, {
      stationPaysGas: message.stationPaysGas === true
    })
  )
  return true
}

const handleGetPendingNearTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const nearController = requireNearController(sendResponse)
  if (!nearController) return true
  respondWithNearOperation(
    message,
    sendResponse,
    nearController.getPendingApproval(message.transactionId)
  )
  return true
}

const handleApproveNearTransfer: RuntimeHandler = (message, sender, sendResponse) => {
  const nearController = requireNearController(sendResponse)
  if (!nearController) return true
  respondWithNearOperation(
    message,
    sendResponse,
    runWithSigningHost(sender, () =>
      nearController.approve(message.transactionId, message.payloadFingerprint)
    )
  )
  return true
}

const handleRejectNearTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const nearController = requireNearController(sendResponse)
  if (!nearController) return true
  respondWithNearOperation(message, sendResponse, nearController.reject(message.transactionId))
  return true
}

const handleResumeNearTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const nearController = requireNearController(sendResponse)
  if (!nearController) return true
  respondWithNearOperation(
    message,
    sendResponse,
    nearController.resumeBroadcast(message.transactionId)
  )
  return true
}

export const transfers_nearHandlers: RuntimeHandlerMap = {
  PREPARE_NEAR_TRANSFER: handlePrepareNearTransfer,
  GET_PENDING_NEAR_TRANSFER: handleGetPendingNearTransfer,
  APPROVE_NEAR_TRANSFER: handleApproveNearTransfer,
  REJECT_NEAR_TRANSFER: handleRejectNearTransfer,
  RESUME_NEAR_TRANSFER: handleResumeNearTransfer
}
