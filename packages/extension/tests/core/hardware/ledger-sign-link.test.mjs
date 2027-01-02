import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  isLedgerTransportUnavailable,
  ledgerSignConfirmPresentation,
  selectSilentLedgerDevice
} from '../../../src/services/hardware/ledger-sign-link.ts'

test('selects a silent Ledger device only when exactly one is permitted', () => {
  const device = { id: 'only' }
  expect(selectSilentLedgerDevice([device])).toBe(device)
  expect(selectSilentLedgerDevice([])).toBeNull()
  expect(selectSilentLedgerDevice([device, { id: 'other' }])).toBeNull()
})

test('presents the Ledger confirm button from the link status', () => {
  expect(ledgerSignConfirmPresentation('checking', false)).toEqual({
    label: 'Connect Ledger',
    loading: true,
    action: 'wait'
  })
  expect(ledgerSignConfirmPresentation('ready', false)).toEqual({
    label: undefined,
    loading: false,
    action: 'sign'
  })
  expect(ledgerSignConfirmPresentation('manual', false)).toEqual({
    label: 'Connect Ledger',
    loading: false,
    action: 'manual'
  })
  expect(ledgerSignConfirmPresentation('checking', true)).toEqual({
    label: undefined,
    loading: false,
    action: 'blocked'
  })
  expect(ledgerSignConfirmPresentation('ready', true)).toEqual({
    label: undefined,
    loading: false,
    action: 'blocked'
  })
})

test('treats an open failure as transport loss and keeps device decisions', () => {
  class OpeningConnectionError {
    _tag = 'ConnectionOpeningError'
    originalError
    constructor(cause) {
      this.originalError = cause instanceof Error ? cause : new Error(String(cause ?? ''))
    }
  }

  expect(isLedgerTransportUnavailable(new OpeningConnectionError('open failed'))).toBe(true)
  expect(isLedgerTransportUnavailable({ _tag: 'ConnectionOpeningError' })).toBe(true)
  expect(isLedgerTransportUnavailable(new Error('GATT connect timed out'))).toBe(true)
  expect(isLedgerTransportUnavailable(new Error('Ledger GATT service not found'))).toBe(true)
  expect(isLedgerTransportUnavailable(new Error('The device disconnected'))).toBe(true)
  expect(isLedgerTransportUnavailable({ name: 'NetworkError' })).toBe(true)
  expect(isLedgerTransportUnavailable({ _tag: 'UnknownDeviceError' })).toBe(true)
  expect(isLedgerTransportUnavailable({ _tag: 'NoAccessibleDeviceError' })).toBe(true)
  expect(
    isLedgerTransportUnavailable({
      name: 'NotFoundError',
      message: 'The device is no longer available.'
    })
  ).toBe(true)
  expect(isLedgerTransportUnavailable({ name: 'NotAllowedError' })).toBe(true)
  expect(isLedgerTransportUnavailable({ name: 'SecurityError' })).toBe(true)
  expect(
    isLedgerTransportUnavailable({
      message: 'connect failed',
      cause: { _tag: 'ConnectionOpeningError' }
    })
  ).toBe(true)

  expect(isLedgerTransportUnavailable({ _tag: 'ActionRefusedError', errorCode: '5501' })).toBe(
    false
  )
  expect(isLedgerTransportUnavailable({ _tag: 'EthAppCommandError', errorCode: '6985' })).toBe(
    false
  )
  expect(isLedgerTransportUnavailable({ _tag: 'ZcashAppCommandError', errorCode: '6985' })).toBe(
    false
  )
  expect(isLedgerTransportUnavailable({ _tag: 'OpenAppCommandError', errorCode: '6807' })).toBe(
    false
  )
  expect(isLedgerTransportUnavailable({ _tag: 'DeviceBusyError' })).toBe(false)
  expect(isLedgerTransportUnavailable({ _tag: 'DeviceBusyError', errorCode: '6901' })).toBe(false)
  expect(
    isLedgerTransportUnavailable(
      new Error('Connected Ledger does not match the approved EVM account')
    )
  ).toBe(false)
  expect(
    isLedgerTransportUnavailable({
      name: 'NotFoundError',
      message: 'User cancelled the requestDevice() chooser.'
    })
  ).toBe(false)
  expect(
    isLedgerTransportUnavailable({
      _tag: 'NoAccessibleDeviceError',
      originalError: { message: 'No selected device' }
    })
  ).toBe(false)
  expect(
    isLedgerTransportUnavailable({
      _tag: 'ConnectionOpeningError',
      originalError: { _tag: 'ActionRefusedError', errorCode: '5501' }
    })
  ).toBe(false)
})
