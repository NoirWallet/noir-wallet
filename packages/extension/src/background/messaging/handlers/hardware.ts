import { backgroundState } from '../../bootstrap/runtime-state'
import { acceptsLedgerIncognitoSender, acceptsLedgerSigningSender } from '../sender-guards'
import {
  cancelLedgerIncognitoRequest,
  cancelLedgerIncognitoRequestsForHost,
  getLedgerIncognitoRequest,
  openLedgerIncognitoTab,
  submitLedgerIncognitoResponse
} from '../../hardware/incognito-device'
import {
  getLedgerSigningRequest,
  submitLedgerSigningResponse,
  cancelLedgerSigning,
  openLedgerSigningTab
} from '../../hardware/ledger-signing-coordinator'
import {
  registerSigningHost,
  registeredSigningHost,
  senderIsRegisteredSigningHost,
  unregisterSigningHost
} from '../../hardware/signing-host'
import { readLedgerProvisioningCredential } from '../../hardware/registry'
import { transferDevice } from '@/core/keyring/protocol/device-transfer'
import {
  isOwnExtensionRouteSender,
  isTrustedRuntimeMessageSender,
  parseTrustedExtensionRuntimeMessage
} from '@/lib/runtime-message-security'
import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

function withLedgerParse(handler: RuntimeHandler): RuntimeHandler {
  return (message, sender, sendResponse) => {
    if (
      typeof message.type !== 'string' ||
      !isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)
    ) {
      sendResponse({ error: 'Unauthorized Ledger runtime sender' })
      return true
    }
    let parsed
    try {
      parsed = parseTrustedExtensionRuntimeMessage(message)
    } catch {
      sendResponse({ error: 'Invalid Ledger runtime message' })
      return true
    }
    return handler(parsed, sender, sendResponse)
  }
}

function signingHostAction(action: (sender: chrome.runtime.MessageSender) => unknown) {
  return withLedgerParse((_message, sender, sendResponse) => {
    try {
      sendResponse({ result: action(sender) })
    } catch (error) {
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger signing host unavailable'
      })
    }
    return true
  })
}

type LedgerOperation = (
  requestId: string,
  sender: chrome.runtime.MessageSender,
  response: unknown
) => Promise<unknown>

function ledgerRequest(
  kind: 'signing' | 'incognito' | 'open-incognito',
  operation: LedgerOperation
) {
  const signing = kind === 'signing'
  const accepts = signing
    ? acceptsLedgerSigningSender
    : kind === 'open-incognito'
      ? senderIsRegisteredSigningHost
      : acceptsLedgerIncognitoSender
  return withLedgerParse((message, sender, sendResponse) => {
    if (!accepts(sender)) {
      sendResponse({
        error: signing
          ? 'Unauthorized Ledger signing sender'
          : 'Unauthorized Ledger Incognito sender'
      })
      return true
    }
    const fallback = signing ? 'Ledger signing failed' : 'Ledger Incognito confirmation failed'
    void operation(message.requestId, sender, message.response)
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error => sendResponse({ error: error instanceof Error ? error.message : fallback }))
    return true
  })
}

const handleGetLedgerProvisioningCredential: RuntimeHandler = (message, sender, sendResponse) => {
  if (!isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-connect')) {
    sendResponse({ error: 'Unauthorized Ledger setup sender' })
    return true
  }
  void readLedgerProvisioningCredential(message.walletId as string)
    .then(result => sendResponse({ result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger Wallet unavailable'
      })
    )
  return true
}

const handleGetHardwareTransferVendor: RuntimeHandler = (message, _sender, sendResponse) => {
  const operation =
    message.family === 'evm'
      ? backgroundState.evmTransferRouter?.getExternalSigningRequest(
          message.transactionId as string
        )
      : message.family === 'bitcoin'
        ? backgroundState.bitcoinTransferController?.getExternalSigningRequest(
            message.transactionId as string
          )
        : undefined
  if (!operation) {
    sendResponse({ error: 'Hardware signing unavailable' })
    return true
  }
  void operation
    .then(result => sendResponse({ result: transferDevice(result) }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Hardware signing unavailable'
      })
    )
  return true
}

export const hardwareExtensionHandlers: RuntimeHandlerMap = {
  GET_LEDGER_SIGNING_REQUEST: ledgerRequest('signing', (requestId, sender) =>
    getLedgerSigningRequest(requestId, sender.tab?.id, sender)
  ),
  SUBMIT_LEDGER_SIGNING_RESPONSE: ledgerRequest('signing', (requestId, sender, response) =>
    submitLedgerSigningResponse(requestId, response, sender.tab?.id, sender)
  ),
  CANCEL_LEDGER_SIGNING_REQUEST: ledgerRequest('signing', (requestId, sender) =>
    getLedgerSigningRequest(requestId, sender.tab?.id, sender).then(() =>
      cancelLedgerSigning(requestId)
    )
  ),
  GET_LEDGER_INCOGNITO_REQUEST: ledgerRequest('incognito', getLedgerIncognitoRequest),
  SUBMIT_LEDGER_INCOGNITO_RESPONSE: ledgerRequest('incognito', (requestId, sender, response) =>
    submitLedgerIncognitoResponse(requestId, response, sender)
  ),
  CANCEL_LEDGER_INCOGNITO_REQUEST: ledgerRequest('incognito', cancelLedgerIncognitoRequest),
  OPEN_LEDGER_SIGNING_TAB: ledgerRequest('signing', (requestId, sender) =>
    openLedgerSigningTab(requestId, sender.tab?.id, sender)
  ),
  OPEN_LEDGER_INCOGNITO_TAB: ledgerRequest('open-incognito', openLedgerIncognitoTab),
  REGISTER_LEDGER_WALLET_HOST: signingHostAction(registerSigningHost),
  UNREGISTER_LEDGER_WALLET_HOST: signingHostAction(sender => {
    const host = registeredSigningHost(sender)
    unregisterSigningHost(sender)
    if (host)
      cancelLedgerIncognitoRequestsForHost(
        host,
        'Incognito setup was interrupted. Review this action again.'
      )
    return true
  }),
  GET_LEDGER_PROVISIONING_CREDENTIAL: withLedgerParse(handleGetLedgerProvisioningCredential),
  GET_HARDWARE_TRANSFER_VENDOR: withLedgerParse(handleGetHardwareTransferVendor)
}
