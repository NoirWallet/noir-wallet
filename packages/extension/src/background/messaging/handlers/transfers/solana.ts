import { backgroundState } from '../../../bootstrap/runtime-state'
import { createSolanaWalletRuntimeError } from '@/core/chains/solana'
import { mapSolanaWalletRuntimeError } from '../../../chains/solana/solana-wallet-runtime-error'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { runWithSigningHost } from '../../../hardware/signing-host'

import type { RuntimeHandler, RuntimeHandlerMap, RuntimeSendResponse } from '../../types'

function requireSolanaController(sendResponse: RuntimeSendResponse) {
  if (!backgroundState.solanaTransferController) {
    sendResponse({ error: createSolanaWalletRuntimeError('unavailable') })
    return null
  }
  return backgroundState.solanaTransferController
}

function respondWithSolanaOperation(
  message: { type: string },
  sendResponse: RuntimeSendResponse,
  operation: Promise<unknown>
) {
  void operation
    .then(result => {
      if (
        [
          'APPROVE_SOLANA_TRANSFER',
          'SUBMIT_KEYSTONE_SOLANA_SIGNATURE',
          'RESUME_SOLANA_TRANSFER'
        ].includes(message.type)
      ) {
        void chrome.alarms.create(SOLANA_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
      }
      sendResponse({ result })
    })
    .catch(error => sendResponse({ error: mapSolanaWalletRuntimeError(error) }))
}

const handlePrepareSolanaTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const solanaController = requireSolanaController(sendResponse)
  if (!solanaController) return true
  respondWithSolanaOperation(
    message,
    sendResponse,
    solanaController.prepare(message.intent, message.nearIntentsBinding)
  )
  return true
}

const handleGetPendingSolanaTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const solanaController = requireSolanaController(sendResponse)
  if (!solanaController) return true
  respondWithSolanaOperation(
    message,
    sendResponse,
    solanaController.getPendingApproval(message.transactionId)
  )
  return true
}

const handleApproveSolanaTransfer: RuntimeHandler = (message, sender, sendResponse) => {
  const solanaController = requireSolanaController(sendResponse)
  if (!solanaController) return true
  respondWithSolanaOperation(
    message,
    sendResponse,
    runWithSigningHost(sender, () =>
      solanaController.approve(message.transactionId, message.payloadFingerprint)
    )
  )
  return true
}

const handleRejectSolanaTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const solanaController = requireSolanaController(sendResponse)
  if (!solanaController) return true
  respondWithSolanaOperation(message, sendResponse, solanaController.reject(message.transactionId))
  return true
}

const handleResumeSolanaTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const solanaController = requireSolanaController(sendResponse)
  if (!solanaController) return true
  respondWithSolanaOperation(
    message,
    sendResponse,
    solanaController.resumeBroadcast(message.transactionId)
  )
  return true
}

export const transfers_solanaHandlers: RuntimeHandlerMap = {
  PREPARE_SOLANA_TRANSFER: handlePrepareSolanaTransfer,
  GET_PENDING_SOLANA_TRANSFER: handleGetPendingSolanaTransfer,
  APPROVE_SOLANA_TRANSFER: handleApproveSolanaTransfer,
  REJECT_SOLANA_TRANSFER: handleRejectSolanaTransfer,
  RESUME_SOLANA_TRANSFER: handleResumeSolanaTransfer
}
