import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  canCreateLedgerWallet,
  ledgerConfirmSelectionMatches,
  ledgerFamilyChoices,
  ledgerImportSelectionsComplete,
  ledgerPickerFamilies,
  ledgerZcashPreviewMatches,
  parseLedgerAccountIndex
} from '../../../src/services/hardware/ledger-connect-model.ts'
import { nextHardwareWalletName } from '../../../src/lib/hardware-connect-options.ts'

test('accepts only canonical nonnegative ZIP-32 account indexes', () => {
  expect(parseLedgerAccountIndex('0')).toBe(0)
  expect(parseLedgerAccountIndex('2147483647')).toBe(2147483647)
  for (const value of ['-1', '01', '1.5', '2147483648', '', ' 1']) {
    expect(parseLedgerAccountIndex(value)).toBeNull()
  }
})

test('new hardware wallet names advance per vendor and avoid existing names', () => {
  const account = (walletId, walletDisplayName, vendor, accountDisplayName) => ({
    walletId,
    walletDisplayName,
    accountDisplayName,
    walletSource: vendor ? { kind: 'hardware', hardware: { vendor } } : { kind: 'software' }
  })
  const accounts = [
    account('ledger-a', 'Ledger Wallet 1', 'ledger', 'Ledger Wallet 1'),
    account('ledger-a', 'Ledger Wallet 1', 'ledger', 'Ledger Wallet 1'),
    account('ledger-b', 'Hidden old name', 'ledger', 'Ledger Wallet 3'),
    account('keystone-a', 'Keystone Wallet 2', 'keystone', 'Account 1'),
    account('software-a', 'Keystone Wallet 3', undefined, 'Keystone Wallet 3')
  ]
  expect(nextHardwareWalletName('ledger', accounts)).toBe('Ledger Wallet 4')
  expect(nextHardwareWalletName('keystone', accounts)).toBe('Keystone Wallet 4')
  expect(nextHardwareWalletName('ledger', [])).toBe('Ledger Wallet 1')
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

test('allows Ledger wallet creation only when the form matches the Add Wallet gate', () => {
  const valid = {
    creating: false,
    walletName: 'Ledger Wallet 1',
    firstWallet: true,
    password: 'password1',
    confirmPassword: 'password1'
  }
  expect(canCreateLedgerWallet(valid)).toBe(true)
  expect(
    canCreateLedgerWallet({ ...valid, firstWallet: false, password: '', confirmPassword: '' })
  ).toBe(true)
  expect(canCreateLedgerWallet({ ...valid, creating: true })).toBe(false)
  expect(canCreateLedgerWallet({ ...valid, walletName: '   ' })).toBe(false)
  expect(canCreateLedgerWallet({ ...valid, walletName: ' Ledger Wallet 1' })).toBe(false)
  expect(canCreateLedgerWallet({ ...valid, walletName: 'a'.repeat(129) })).toBe(false)
  expect(canCreateLedgerWallet({ ...valid, walletName: 'a'.repeat(128) })).toBe(true)
  expect(canCreateLedgerWallet({ ...valid, password: 'short', confirmPassword: 'short' })).toBe(
    false
  )
  expect(canCreateLedgerWallet({ ...valid, confirmPassword: 'password2' })).toBe(false)
})

test('treats a confirm Retry as valid only while the visible Ledger selection is unchanged', () => {
  const snapshot = {
    family: 'near',
    path: "m/44'/397'/0'/0'/1'",
    nearAccountIds: ['alice.near', 'implicit']
  }
  expect(
    ledgerConfirmSelectionMatches(snapshot, {
      family: 'near',
      path: "m/44'/397'/0'/0'/1'",
      nearAccountIds: ['implicit', 'alice.near']
    })
  ).toBe(true)
  expect(
    ledgerConfirmSelectionMatches(snapshot, {
      family: 'near',
      path: "m/44'/397'/1'/0'/1'",
      nearAccountIds: ['alice.near', 'implicit']
    })
  ).toBe(false)
  expect(
    ledgerConfirmSelectionMatches(snapshot, {
      family: 'near',
      path: "m/44'/397'/0'/0'/1'",
      nearAccountIds: ['implicit']
    })
  ).toBe(false)
  expect(
    ledgerConfirmSelectionMatches(
      { family: 'zcash', path: "m/32'/133'/0'", nearAccountIds: [] },
      { family: 'zcash', path: "m/32'/133'/1'", nearAccountIds: [] }
    )
  ).toBe(false)
})

test('treats a Ledger import selection as complete only when every family is chosen', () => {
  const evm = {
    family: 'evm',
    accountIndex: 0,
    derivationPath: "m/44'/60'/0'/0/0",
    publicKey: '0xpub',
    address: '0xabc'
  }
  const solana = {
    family: 'solana',
    accountIndex: 0,
    derivationPath: "m/44'/501'/0'/0'",
    publicKey: 'solpub',
    address: 'soladdr'
  }
  const near = {
    family: 'near',
    accountIndex: 0,
    derivationPath: "m/44'/397'/0'/0'/1'",
    publicKey: 'ed25519:near',
    address: 'a'.repeat(64)
  }
  const zcashPreview = {
    derivationPath: "m/32'/133'/0'",
    displayAddress: 'u1preview'
  }
  expect(
    ledgerImportSelectionsComplete({
      families: ['evm', 'solana'],
      selectedAccounts: [solana],
      zcashPath: undefined,
      zcashPreview: undefined,
      nearAccountIds: undefined
    })
  ).toBe(false)
  expect(
    ledgerImportSelectionsComplete({
      families: ['zcash', 'evm'],
      selectedAccounts: [evm],
      zcashPath: zcashPreview.derivationPath,
      zcashPreview: undefined,
      nearAccountIds: undefined
    })
  ).toBe(false)
  expect(
    ledgerImportSelectionsComplete({
      families: ['near'],
      selectedAccounts: [near],
      zcashPath: undefined,
      zcashPreview: undefined,
      nearAccountIds: undefined
    })
  ).toBe(false)
  expect(
    ledgerImportSelectionsComplete({
      families: ['near'],
      selectedAccounts: [near],
      zcashPath: undefined,
      zcashPreview: undefined,
      nearAccountIds: []
    })
  ).toBe(false)
  expect(
    ledgerImportSelectionsComplete({
      families: ['zcash', 'evm', 'near'],
      selectedAccounts: [evm, near],
      zcashPath: zcashPreview.derivationPath,
      zcashPreview,
      nearAccountIds: ['implicit']
    })
  ).toBe(true)
})

test('rejects a Zcash export when the live preview no longer matches Continue', () => {
  const preview = {
    derivationPath: "m/32'/133'/0'",
    displayAddress: 'u1preview'
  }
  expect(ledgerZcashPreviewMatches(preview, preview)).toBe(true)
  expect(
    ledgerZcashPreviewMatches(preview, {
      derivationPath: "m/32'/133'/0'",
      displayAddress: 'u1other'
    })
  ).toBe(false)
  expect(
    ledgerZcashPreviewMatches(preview, {
      derivationPath: "m/32'/133'/1'",
      displayAddress: 'u1preview'
    })
  ).toBe(false)
})
