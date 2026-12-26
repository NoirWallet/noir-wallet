import { backgroundState } from '../../../bootstrap/runtime-state'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '../../../chains/bitcoin/bitcoin-transaction-monitor'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '../../../chains/bitcoin/bitcoin-wallet-runtime-error'
import { senderIsRegisteredSigningHost } from '../../../hardware/signing-host'

import type { RuntimeHandler, RuntimeHandlerMap, RuntimeSendResponse } from '../../types'

function requireBitcoinController(sendResponse: RuntimeSendResponse) {
  if (!backgroundState.bitcoinTransferController) {
    sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
    return null
  }
  return backgroundState.bitcoinTransferController
}

function acceptsBitcoinSigningSender(sender: chrome.runtime.MessageSender) {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/bitcoin-sign') ||
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
    senderIsRegisteredSigningHost(sender)
  )
}

function respondWithBitcoinOperation(
  message: { type: string; transactionId?: unknown },
  sendResponse: RuntimeSendResponse,
  operation: Promise<unknown>
) {
  void operation
    .then(result => {
      if (
        [
          'APPROVE_BITCOIN_TRANSFER',
          'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE',
          'RESUME_BITCOIN_TRANSFER'
        ].includes(message.type)
      ) {
        void chrome.alarms.create(BITCOIN_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
      }
      if (message.type === 'SUBMIT_KEYSTONE_BITCOIN_SIGNATURE') {
        void chrome.runtime
          .sendMessage({
            type: 'LEDGER_DURABLE_SIGNING_COMPLETED',
            family: 'bitcoin',
            transactionId: message.transactionId
          })
          .catch(() => {})
      }
      sendResponse({ result })
    })
    .catch(error => {
      sendResponse({ error: mapBitcoinWalletRuntimeError(error) })
    })
}

const handlePrepareBitcoinTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.prepare(
      message.intent,
      message.nearIntentsBinding,
      message.feeTier,
      message.bitcoinAddressType,
      undefined,
      message.rheaSwapBinding
    )
  )
  return true
}

const handleGetPendingBitcoinTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.getPendingApproval(message.transactionId)
  )
  return true
}

const handleApproveBitcoinTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.approve(message.transactionId, message.payloadFingerprint)
  )
  return true
}

const handleGetKeystoneBitcoinSigningRequest: RuntimeHandler = (message, sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  if (!acceptsBitcoinSigningSender(sender)) {
    sendResponse({ error: createBitcoinWalletRuntimeError('invalid-request') })
    return true
  }
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.getExternalSigningRequest(message.transactionId)
  )
  return true
}

const handleSubmitKeystoneBitcoinSignature: RuntimeHandler = (message, sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  if (!acceptsBitcoinSigningSender(sender)) {
    sendResponse({ error: createBitcoinWalletRuntimeError('invalid-request') })
    return true
  }
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.submitExternalSignature(
      message.transactionId,
      message.payloadFingerprint,
      message.signedPsbtBase64
    )
  )
  return true
}

const handleRejectBitcoinTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  respondWithBitcoinOperation(message, sendResponse, controller.reject(message.transactionId))
  return true
}

const handleResumeBitcoinTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = requireBitcoinController(sendResponse)
  if (!controller) return true
  respondWithBitcoinOperation(
    message,
    sendResponse,
    controller.resumeBroadcast(message.transactionId)
  )
  return true
}

export const transfers_bitcoinHandlers: RuntimeHandlerMap = {
  PREPARE_BITCOIN_TRANSFER: handlePrepareBitcoinTransfer,
  GET_PENDING_BITCOIN_TRANSFER: handleGetPendingBitcoinTransfer,
  APPROVE_BITCOIN_TRANSFER: handleApproveBitcoinTransfer,
  GET_KEYSTONE_BITCOIN_SIGNING_REQUEST: handleGetKeystoneBitcoinSigningRequest,
  SUBMIT_KEYSTONE_BITCOIN_SIGNATURE: handleSubmitKeystoneBitcoinSignature,
  REJECT_BITCOIN_TRANSFER: handleRejectBitcoinTransfer,
  RESUME_BITCOIN_TRANSFER: handleResumeBitcoinTransfer
}
