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

const LEDGER_RUNTIME_TYPES = [
  'GET_LEDGER_SIGNING_REQUEST',
  'SUBMIT_LEDGER_SIGNING_RESPONSE',
  'CANCEL_LEDGER_SIGNING_REQUEST',
  'GET_LEDGER_INCOGNITO_REQUEST',
  'SUBMIT_LEDGER_INCOGNITO_RESPONSE',
  'CANCEL_LEDGER_INCOGNITO_REQUEST',
  'OPEN_LEDGER_SIGNING_TAB',
  'OPEN_LEDGER_INCOGNITO_TAB',
  'REGISTER_LEDGER_WALLET_HOST',
  'UNREGISTER_LEDGER_WALLET_HOST',
  'GET_LEDGER_PROVISIONING_CREDENTIAL',
  'GET_HARDWARE_TRANSFER_VENDOR'
]

function parseLedgerRuntimeMessage(
  message: Record<string, any>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
): Record<string, any> | null {
  if (typeof message.type !== 'string' || !LEDGER_RUNTIME_TYPES.includes(message.type)) {
    return message
  }
  if (!isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)) {
    sendResponse({ error: 'Unauthorized Ledger runtime sender' })
    return null
  }
  try {
    return parseTrustedExtensionRuntimeMessage(message) as Record<string, any>
  } catch {
    sendResponse({ error: 'Invalid Ledger runtime message' })
    return null
  }
}

function withLedgerParse(handler: RuntimeHandler): RuntimeHandler {
  return (message, sender, sendResponse) => {
    const parsed = parseLedgerRuntimeMessage(message, sender, sendResponse)
    if (!parsed) return true
    return handler(parsed, sender, sendResponse)
  }
}

const handleRegisterLedgerWalletHost: RuntimeHandler = (message, sender, sendResponse) => {
  if (
    typeof message.type !== 'string' ||
    !isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)
  ) {
    sendResponse({ error: 'Unauthorized Ledger runtime sender' })
    return true
  }
  try {
    sendResponse({ result: registerSigningHost(sender) })
  } catch (error) {
    sendResponse({
      error: error instanceof Error ? error.message : 'Ledger signing host unavailable'
    })
  }
  return true
}

const handleUnregisterLedgerWalletHost: RuntimeHandler = (message, sender, sendResponse) => {
  if (
    typeof message.type !== 'string' ||
    !isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)
  ) {
    sendResponse({ error: 'Unauthorized Ledger runtime sender' })
    return true
  }
  try {
    const host = registeredSigningHost(sender)
    unregisterSigningHost(sender)
    if (host) {
      cancelLedgerIncognitoRequestsForHost(
        host,
        'Incognito setup was interrupted. Review this action again.'
      )
    }
    sendResponse({ result: true })
  } catch (error) {
    sendResponse({
      error: error instanceof Error ? error.message : 'Ledger signing host unavailable'
    })
  }
  return true
}

const handleOpenLedgerSigningTab: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerSigningSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger signing sender' })
    return true
  }
  void openLedgerSigningTab(message.requestId as string, sender.tab?.id, sender)
    .then(() => sendResponse({ result: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger signing failed'
      })
    )
  return true
}

const handleOpenLedgerIncognitoTab: RuntimeHandler = (message, sender, sendResponse) => {
  if (!senderIsRegisteredSigningHost(sender)) {
    sendResponse({ error: 'Unauthorized Ledger Incognito sender' })
    return true
  }
  void openLedgerIncognitoTab(message.requestId as string, sender)
    .then(() => sendResponse({ result: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger Incognito confirmation failed'
      })
    )
  return true
}

const handleGetLedgerSigningRequest: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerSigningSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger signing sender' })
    return true
  }
  void getLedgerSigningRequest(message.requestId as string, sender.tab?.id, sender)
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Ledger signing failed' })
    )
  return true
}

const handleSubmitLedgerSigningResponse: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerSigningSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger signing sender' })
    return true
  }
  void submitLedgerSigningResponse(
    message.requestId as string,
    message.response,
    sender.tab?.id,
    sender
  )
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Ledger signing failed' })
    )
  return true
}

const handleCancelLedgerSigningRequest: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerSigningSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger signing sender' })
    return true
  }
  void getLedgerSigningRequest(message.requestId as string, sender.tab?.id, sender)
    .then(() => cancelLedgerSigning(message.requestId as string))
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({ error: error instanceof Error ? error.message : 'Ledger signing failed' })
    )
  return true
}

const handleGetLedgerIncognitoRequest: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerIncognitoSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger Incognito sender' })
    return true
  }
  void getLedgerIncognitoRequest(message.requestId as string, sender)
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger Incognito confirmation failed'
      })
    )
  return true
}

const handleSubmitLedgerIncognitoResponse: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerIncognitoSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger Incognito sender' })
    return true
  }
  void submitLedgerIncognitoResponse(message.requestId as string, message.response, sender)
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger Incognito confirmation failed'
      })
    )
  return true
}

const handleCancelLedgerIncognitoRequest: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsLedgerIncognitoSender(sender)) {
    sendResponse({ error: 'Unauthorized Ledger Incognito sender' })
    return true
  }
  void cancelLedgerIncognitoRequest(message.requestId as string, sender)
    .then(result => sendResponse({ result: result ?? true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Ledger Incognito confirmation failed'
      })
    )
  return true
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
  GET_LEDGER_SIGNING_REQUEST: withLedgerParse(handleGetLedgerSigningRequest),
  SUBMIT_LEDGER_SIGNING_RESPONSE: withLedgerParse(handleSubmitLedgerSigningResponse),
  CANCEL_LEDGER_SIGNING_REQUEST: withLedgerParse(handleCancelLedgerSigningRequest),
  GET_LEDGER_INCOGNITO_REQUEST: withLedgerParse(handleGetLedgerIncognitoRequest),
  SUBMIT_LEDGER_INCOGNITO_RESPONSE: withLedgerParse(handleSubmitLedgerIncognitoResponse),
  CANCEL_LEDGER_INCOGNITO_REQUEST: withLedgerParse(handleCancelLedgerIncognitoRequest),
  OPEN_LEDGER_SIGNING_TAB: withLedgerParse(handleOpenLedgerSigningTab),
  OPEN_LEDGER_INCOGNITO_TAB: withLedgerParse(handleOpenLedgerIncognitoTab),
  REGISTER_LEDGER_WALLET_HOST: withLedgerParse(handleRegisterLedgerWalletHost),
  UNREGISTER_LEDGER_WALLET_HOST: withLedgerParse(handleUnregisterLedgerWalletHost),
  GET_LEDGER_PROVISIONING_CREDENTIAL: withLedgerParse(handleGetLedgerProvisioningCredential),
  GET_HARDWARE_TRANSFER_VENDOR: withLedgerParse(handleGetHardwareTransferVendor)
}
