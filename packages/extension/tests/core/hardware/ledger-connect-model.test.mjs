import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  ledgerAccountChoiceLabel,
  ledgerFamilyChoices,
  ledgerPickerFamilies,
  parseLedgerAccountIndex
} from '../../../src/popup/services/ledger-connect-model.ts'
import { nextHardwareWalletName } from '../../../src/lib/hardware-connect-options.ts'

test('accepts only canonical nonnegative ZIP-32 account indexes', () => {
  expect(parseLedgerAccountIndex('0')).toBe(0)
  expect(parseLedgerAccountIndex('2147483647')).toBe(2147483647)
  for (const value of ['-1', '01', '1.5', '2147483648', '', ' 1']) {
    expect(parseLedgerAccountIndex(value)).toBeNull()
  }
})

test('new hardware wallet names advance per vendor and avoid existing names', () => {
  const account = (walletId, walletDisplayName, vendor) => ({
    walletId,
    walletDisplayName,
    walletSource: vendor ? { kind: 'hardware', hardware: { vendor } } : { kind: 'software' }
  })
  const accounts = [
    account('ledger-a', 'Ledger Wallet 1', 'ledger'),
    account('ledger-a', 'Ledger Wallet 1', 'ledger'),
    account('ledger-b', 'Ledger Wallet 3', 'ledger'),
    account('keystone-a', 'Keystone Wallet 2', 'keystone'),
    account('software-a', 'Keystone Wallet 3')
  ]
  expect(nextHardwareWalletName('ledger', accounts)).toBe('Ledger Wallet 4')
  expect(nextHardwareWalletName('keystone', accounts)).toBe('Keystone Wallet 4')
  expect(nextHardwareWalletName('ledger', [])).toBe('Ledger Wallet 1')
})

test('labels a Ledger account with the wallet name as Account N', () => {
  expect(ledgerAccountChoiceLabel('Ledger Wallet 2', { index: 0, name: 'Ledger Wallet 2' })).toBe(
    'Account 1'
  )
  expect(ledgerAccountChoiceLabel('Ledger Wallet 2', { index: 3, name: 'Ledger Wallet 2' })).toBe(
    'Account 4'
  )
  expect(ledgerAccountChoiceLabel('Ledger Wallet 2', { index: 0, name: 'Savings' })).toBe('Savings')
})

test('keeps unregistered Ledger families, including Zcash, in selection order', () => {
  expect(ledgerPickerFamilies(['zcash', 'evm'], [])).toEqual(['zcash', 'evm'])
  expect(ledgerPickerFamilies(['zcash', 'evm'], ['zcash'])).toEqual(['evm'])
})

test('places enabled Ledger families before disabled families', () => {
  expect(ledgerFamilyChoices(['zcash', 'evm', 'near'])).toEqual([
    { family: 'zcash', enabled: true },
    { family: 'evm', enabled: true },
    { family: 'near', enabled: true },
    { family: 'bitcoin', enabled: false },
    { family: 'solana', enabled: false }
  ])
  expect(ledgerFamilyChoices(['zcash', 'bitcoin', 'evm', 'solana', 'near'])).toEqual([
    { family: 'zcash', enabled: true },
    { family: 'bitcoin', enabled: true },
    { family: 'evm', enabled: true },
    { family: 'solana', enabled: true },
    { family: 'near', enabled: true }
  ])
})
