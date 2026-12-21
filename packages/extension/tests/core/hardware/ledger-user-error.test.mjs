import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { it } from 'node:test'
import { formatHardwareSigningError } from '../../../src/lib/hardware-signing-error.ts'
import {
  attachLedgerOperationApp,
  ledgerUserErrorMessage
} from '../../../src/lib/ledger/user-error.ts'

const { NoAccessibleDeviceError } = createRequire(import.meta.url)(
  '@ledgerhq/device-management-kit'
)

function deviceError(tag, message, errorCode, operation) {
  const error = new Error(`${message} (${tag}/${errorCode})`)
  Object.defineProperty(error, 'cause', { value: { _tag: tag, message, errorCode } })
  attachLedgerOperationApp(error, operation)
  return error
}

function unknownDaError(message) {
  const cause = {
    _tag: 'UnknownDAError',
    originalError: new Error(message)
  }
  const error = new Error(`${message} (UnknownDAError)`)
  Object.defineProperty(error, 'cause', { value: cause })
  return error
}

it('explains a missing Ledger app without repeating the vendor error code', () => {
  const cases = [
    ['zcash_get_app_config', 'Zcash Shielded'],
    ['evm_get_address', 'Ethereum'],
    ['Export Solana account', 'Solana'],
    ['open_app:Bitcoin Test', 'Bitcoin Test'],
    ['open_app:NEAR', 'NEAR']
  ]
  for (const [operation, appName] of cases) {
    const error = deviceError('OpenAppCommandError', 'Unknown application name', '6807', operation)
    const message = ledgerUserErrorMessage(error)
    assert.equal(
      message,
      `The ${appName} app is not installed on this Ledger. Install it in Ledger Wallet, then try again.`
    )
    assert.equal(message.includes('errorCode='), false)
    const diagnostic = formatHardwareSigningError(error)
    assert.match(diagnostic, /OpenAppCommandError/)
    assert.match(diagnostic, /errorCode=6807/)
    assert.doesNotMatch(diagnostic, /Install it in Ledger Wallet/)
  }
})

it('explains a device cancellation without repeating the vendor error code', () => {
  const error = deviceError(
    'ActionRefusedError',
    'Action refused on device.',
    '5501',
    'zcash_sign_pczt_transaction'
  )
  const message = ledgerUserErrorMessage(error)
  assert.equal(
    message,
    'The action was cancelled on your Ledger. Try again and approve it on the device.'
  )
  assert.equal(message.includes('errorCode='), false)
  const diagnostic = formatHardwareSigningError(error)
  assert.match(diagnostic, /ActionRefusedError/)
  assert.match(diagnostic, /errorCode=5501/)
  assert.doesNotMatch(diagnostic, /cancelled on your Ledger/)
})

it('explains an Ethereum or Zcash rejection without repeating the vendor error code', () => {
  const cases = [
    ['EthAppCommandError', 'Condition not satisfied', 'evm_get_address'],
    ['ZcashAppCommandError', 'UserRejectedError', 'zcash_get_full_viewing_key']
  ]
  for (const [tag, rawMessage, operation] of cases) {
    const error = deviceError(tag, rawMessage, '6985', operation)
    const message = ledgerUserErrorMessage(error)
    assert.equal(
      message,
      'The action was cancelled on your Ledger. Try again and approve it on the device.'
    )
    assert.equal(message.includes('errorCode='), false)
    const diagnostic = formatHardwareSigningError(error)
    assert.match(diagnostic, new RegExp(tag))
    assert.match(diagnostic, /errorCode=6985/)
    assert.doesNotMatch(diagnostic, /cancelled on your Ledger/)
  }
  const otherApp = deviceError('BtcAppCommandError', 'User rejected', '6985', 'bitcoin_address')
  assert.equal(ledgerUserErrorMessage(otherApp), null)
})

it('explains the reported Zcash rejection diagnostic string', () => {
  const reported =
    'Error: UserRejectedError (ZcashAppCommandError/6985) → ZcashAppCommandError: UserRejectedError: errorCode=6985'
  const message = ledgerUserErrorMessage(new Error(reported))
  assert.equal(
    message,
    'The action was cancelled on your Ledger. Try again and approve it on the device.'
  )
  assert.equal(message.includes('errorCode='), false)
})

it('uses a generic missing-app message when the operation does not name an app', () => {
  const error = deviceError(
    'OpenAppCommandError',
    'Unknown application name',
    '6807',
    'device_action'
  )
  assert.equal(
    ledgerUserErrorMessage(error),
    'The app for this chain is not installed on this Ledger. Install it in Ledger Wallet, then try again.'
  )
})

const SELECTION_CANCELLED_MESSAGE =
  'No Ledger was selected. Choose your device to continue.'

it('explains a cancelled device chooser without repeating the diagnostic chain', () => {
  const error = new NoAccessibleDeviceError('No selected device')
  assert.equal(ledgerUserErrorMessage(error), SELECTION_CANCELLED_MESSAGE)
  const diagnostic = formatHardwareSigningError(error)
  assert.equal(
    diagnostic,
    'NoAccessibleDeviceError → Error: No selected device → No selected device'
  )
  assert.equal(diagnostic.includes(SELECTION_CANCELLED_MESSAGE), false)

  const chooser = new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
  assert.equal(ledgerUserErrorMessage(chooser), SELECTION_CANCELLED_MESSAGE)

  const denied = new NoAccessibleDeviceError(
    new DOMException('Access denied to HID device', 'NotAllowedError')
  )
  assert.equal(ledgerUserErrorMessage(denied), null)
  assert.equal(formatHardwareSigningError(denied).includes(SELECTION_CANCELLED_MESSAGE), false)
})

it('leaves unrelated Ledger failures to the diagnostic formatter', () => {
  const error = new Error('HID connection failed')
  assert.equal(ledgerUserErrorMessage(error), null)
  assert.match(formatHardwareSigningError(error), /HID connection failed/)
})

const DEVICE_BUSY_MESSAGE =
  'Your Ledger is busy with another screen. Close it on the device, then try again.'

it('explains a Ledger that is still showing another screen', () => {
  const reported =
    'Error: Unexpected device exchange error happened. (UnknownDeviceExchangeError) → UnknownDeviceExchangeError: Unexpected device exchange error happened. → UnknownError: errorCode=6901'
  const fromReport = ledgerUserErrorMessage(new Error(reported))
  assert.equal(fromReport, DEVICE_BUSY_MESSAGE)
  assert.equal(fromReport.includes('errorCode='), false)

  const error = new Error(
    'Unexpected device exchange error happened. (UnknownDeviceExchangeError)'
  )
  Object.defineProperty(error, 'cause', {
    value: {
      _tag: 'UnknownDeviceExchangeError',
      message: 'Unexpected device exchange error happened.',
      originalError: { message: 'UnknownError', errorCode: '6901' }
    }
  })
  assert.equal(ledgerUserErrorMessage(error), DEVICE_BUSY_MESSAGE)
  const diagnostic = formatHardwareSigningError(error)
  assert.match(diagnostic, /errorCode=6901/)
  assert.doesNotMatch(diagnostic, /another screen/)

  const numericCode = new Error('device exchange failed')
  Object.defineProperty(numericCode, 'cause', {
    value: { message: 'UnknownError', errorCode: 6901 }
  })
  assert.equal(ledgerUserErrorMessage(numericCode), DEVICE_BUSY_MESSAGE)

  const busyTag = new Error('Device is busy')
  Object.defineProperty(busyTag, 'cause', {
    value: { _tag: 'DeviceBusyError', message: 'Device is busy, please try again later' }
  })
  assert.equal(ledgerUserErrorMessage(busyTag), DEVICE_BUSY_MESSAGE)

  const otherStatus = new Error(
    'Unexpected device exchange error happened. (UnknownDeviceExchangeError)'
  )
  Object.defineProperty(otherStatus, 'cause', {
    value: {
      _tag: 'UnknownDeviceExchangeError',
      message: 'Unexpected device exchange error happened.',
      originalError: { message: 'UnknownError', errorCode: '6b0c' }
    }
  })
  assert.equal(ledgerUserErrorMessage(otherStatus), null)
})

const LOST_STATUS_MESSAGE =
  'Your Ledger did not finish this request. Unlock the device, keep the correct app open, and try again.'

it('explains a signing result that lost its device status', () => {
  const reported =
    'Error: No error in final state (UnknownDAError) → UnknownDAError → Error: No error in final state'
  assert.equal(ledgerUserErrorMessage(new Error(reported)), LOST_STATUS_MESSAGE)

  const error = unknownDaError('No error in final state')
  assert.equal(ledgerUserErrorMessage(error), LOST_STATUS_MESSAGE)
  const diagnostic = formatHardwareSigningError(error)
  assert.equal(diagnostic, reported)
  assert.doesNotMatch(diagnostic, /did not finish this request/)
})

it('names the Ethereum app when a signing request did not finish', () => {
  const error = unknownDaError('No error in final state')
  attachLedgerOperationApp(error, 'evm_sign_transaction')
  assert.equal(
    ledgerUserErrorMessage(error),
    'The Ethereum app did not finish this request. Unlock your Ledger, keep Ethereum open, and try again.'
  )
  assert.doesNotMatch(formatHardwareSigningError(error), /did not finish this request/)
})

it('explains a Solana result that has no error or signature', () => {
  assert.equal(
    ledgerUserErrorMessage(new Error('No error or signature available')),
    LOST_STATUS_MESSAGE
  )

  const error = unknownDaError('No error or signature available')
  assert.equal(ledgerUserErrorMessage(error), LOST_STATUS_MESSAGE)
  assert.doesNotMatch(formatHardwareSigningError(error), /did not finish this request/)
})

it('leaves a specific UnknownDAError to the diagnostic formatter', () => {
  const cause = {
    _tag: 'UnknownDAError',
    originalError: new Error('HID connection failed')
  }
  assert.equal(ledgerUserErrorMessage(cause), null)

  const error = unknownDaError('HID connection failed')
  assert.equal(ledgerUserErrorMessage(error), null)
  assert.match(formatHardwareSigningError(error), /HID connection failed/)
  assert.doesNotMatch(formatHardwareSigningError(error), /did not finish this request/)
})
