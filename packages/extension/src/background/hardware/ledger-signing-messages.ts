import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import {
  getLedgerSigningRequest,
  submitLedgerSigningResponse,
  cancelLedgerSigning
} from './ledger-signing-coordinator'
import { readLedgerProvisioningCredential } from './ledger-signing-bridge'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'

export function createLedgerSigningHandlers({
  multichainRuntime
}: {
  multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    'evmTransferRouter' | 'bitcoinTransferController'
  >
}) {
  const handleSigningRequest: MessageHandler = (message, sender, sendResponse) => {
    if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')) {
      sendResponse({ error: 'Unauthorized Ledger signing sender' })
      return true
    }
    const operation =
      message.type === 'GET_LEDGER_SIGNING_REQUEST'
        ? getLedgerSigningRequest(message.requestId, sender.tab?.id)
        : message.type === 'SUBMIT_LEDGER_SIGNING_RESPONSE'
          ? submitLedgerSigningResponse(message.requestId, message.response, sender.tab?.id)
          : getLedgerSigningRequest(message.requestId, sender.tab?.id).then(() =>
              cancelLedgerSigning(message.requestId)
            )
    void operation
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Ledger signing failed' })
      )
    return true
  }
  return {
    GET_LEDGER_SIGNING_REQUEST: handleSigningRequest,
    SUBMIT_LEDGER_SIGNING_RESPONSE: handleSigningRequest,
    CANCEL_LEDGER_SIGNING_REQUEST: handleSigningRequest,
    GET_LEDGER_PROVISIONING_CREDENTIAL(message, sender, sendResponse) {
      if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
        sendResponse({ error: 'Unauthorized Ledger setup sender' })
        return true
      }
      void readLedgerProvisioningCredential(message.walletId)
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Ledger Wallet unavailable'
          })
        )
      return true
    },
    GET_HARDWARE_TRANSFER_VENDOR(message, _sender, sendResponse) {
      const operation =
        message.family === 'evm'
          ? multichainRuntime.evmTransferRouter?.getExternalSigningRequest(message.transactionId)
          : message.family === 'bitcoin'
            ? multichainRuntime.bitcoinTransferController?.getExternalSigningRequest(
                message.transactionId
              )
            : undefined
      if (!operation) {
        sendResponse({ error: 'Hardware signing unavailable' })
        return true
      }
      void operation
        .then(result => sendResponse({ result: result?.vendor ?? 'keystone' }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Hardware signing unavailable'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}
