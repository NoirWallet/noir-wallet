import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  composeLedgerNearDerivationPath,
  ledgerEvmDerivationPath,
  ledgerNearDerivationPath,
  ledgerSolanaDerivationPath,
  validateLedgerEvmDerivationPath,
  validateLedgerNearDerivationPath,
  validateLedgerSolanaDerivationPath
} from '../../../src/core/wallet/ledger-derivation-path.ts'

it('generates and accepts Ledger account paths used by common wallets', () => {
  for (const [mode, expected] of [
    ['ledger-live', "m/44'/60'/3'/0/0"],
    ['standard', "m/44'/60'/0'/0/3"],
    ['legacy', "m/44'/60'/0'/3"]
  ]) {
    assert.equal(validateLedgerEvmDerivationPath(ledgerEvmDerivationPath(mode, 3)), expected)
  }
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/2'/7"), "m/44'/60'/2'/7")
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/0'/4"), "m/44'/60'/0'/4")
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/5'/0/3"), "m/44'/60'/5'/0/3")
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/2'/0/7"), "m/44'/60'/2'/0/7")
  for (const [mode, expected] of [
    ['standard', "m/44'/501'/3'/0'"],
    ['legacy', "m/44'/501'/3'"]
  ]) {
    assert.equal(validateLedgerSolanaDerivationPath(ledgerSolanaDerivationPath(mode, 3)), expected)
  }
  assert.equal(
    validateLedgerSolanaDerivationPath(ledgerSolanaDerivationPath('root', 0)),
    "m/44'/501'"
  )
  assert.equal(validateLedgerSolanaDerivationPath("m/44'/501'/3'/0'/2'"), "m/44'/501'/3'/0'/2'")
  assert.equal(
    validateLedgerNearDerivationPath(ledgerNearDerivationPath('standard', 3)),
    "m/44'/397'/0'/0'/3'"
  )
  assert.equal(
    validateLedgerNearDerivationPath(ledgerNearDerivationPath('noir', 3)),
    "m/44'/397'/3'/0'/1'"
  )
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0'", 0), "m/44'/397'/0'/0'/0'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0'", 1), "m/44'/397'/0'/0'/1'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/2'/0'", 1), "m/44'/397'/2'/0'/1'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0", 0), null)
  assert.equal(composeLedgerNearDerivationPath(" 44'/397'/0'/0'", 0), null)
})

it('rejects ambiguous and overflowing paths before device access', () => {
  for (const validate of [
    validateLedgerEvmDerivationPath,
    validateLedgerSolanaDerivationPath,
    validateLedgerNearDerivationPath
  ]) {
    assert.throws(() => validate("m/44'/999'/2147483648'"), /Ledger/)
    assert.throws(() => validate("m/44'/999'/00'"), /canonical/i)
  }
  assert.throws(() => validateLedgerEvmDerivationPath("m/44'/60'/0'/0'/1'"), /path/)
  assert.throws(() => validateLedgerEvmDerivationPath("m/44'/60'/2'/1/7"), /path/)
  assert.throws(() => validateLedgerSolanaDerivationPath("m/44'/501'/0'/0"), /path/)
  assert.throws(() => ledgerSolanaDerivationPath('root', 1), /root/)
  assert.throws(() => ledgerNearDerivationPath('standard', 0x80000000), /index/)
})
