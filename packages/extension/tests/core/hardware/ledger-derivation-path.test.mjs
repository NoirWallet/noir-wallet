import assert from 'node:assert/strict'
import { it } from 'node:test'
import { validateLedgerEvmSigningPath } from '../../../src/core/keyring/protocol/ledger-signing.ts'
import {
  assertDiscoverableEvmPath,
  hardwareIncognitoPath
} from '../../../src/core/wallet/hardware-incognito-path.ts'
import {
  composeLedgerNearDerivationPath,
  ledgerSolanaDerivationPath,
  validateLedgerEvmDerivationPath,
  validateLedgerNearDerivationPath,
  validateLedgerSolanaDerivationPath
} from '../../../src/core/wallet/ledger-derivation-path.ts'

it('keeps Ledger EVM Public discovery separate from its matching Private signing paths', () => {
  for (const [publicPath, privatePath, previous] of [
    ["m/44'/60'/3'/0/0", "m/44'/60'/1000003'/0/0", "m/44'/60'/3'/1/0"],
    ["m/44'/60'/0'/0/3", "m/44'/60'/1000000'/0/3", "m/44'/60'/0'/1/3"],
    ["m/44'/60'/0'/3", "m/44'/60'/1000000'/3", "m/44'/60'/0'/2/3"],
    ["m/44'/60'/2'/7", "m/44'/60'/1000002'/7", "m/44'/60'/2'/2/7"],
    ["m/44'/60'/999999'/0/3", "m/44'/60'/1999999'/0/3", "m/44'/60'/999999'/1/3"]
  ]) {
    assertDiscoverableEvmPath(publicPath)
    assert.equal(hardwareIncognitoPath(publicPath), privatePath)
    assert.equal(hardwareIncognitoPath(publicPath, 'hardware-incognito-v1'), previous)
    assert.equal(validateLedgerEvmSigningPath(previous), previous)
    assert.equal(validateLedgerEvmSigningPath(privatePath), privatePath)
    assert.throws(() => assertDiscoverableEvmPath(privatePath), /reserved/)
    assert.throws(() => hardwareIncognitoPath(privatePath), /range/)
  }
  for (const path of ["m/44'/60'/2000000'/0/0", "m/44'/60'/2147483647'/0/0"]) {
    assertDiscoverableEvmPath(path)
    assert.throws(() => hardwareIncognitoPath(path), /range/)
  }
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/0'/4"), "m/44'/60'/0'/4")
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/5'/0/3"), "m/44'/60'/5'/0/3")
  assert.equal(validateLedgerEvmDerivationPath("m/44'/60'/2'/0/7"), "m/44'/60'/2'/0/7")
})

it('generates and accepts Ledger Solana and NEAR paths used by common wallets', () => {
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
    validateLedgerNearDerivationPath(composeLedgerNearDerivationPath("44'/397'/0'/0'", 3)),
    "m/44'/397'/0'/0'/3'"
  )
  assert.equal(validateLedgerNearDerivationPath("m/44'/397'/3'/0'/1'"), "m/44'/397'/3'/0'/1'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0'", 0), "m/44'/397'/0'/0'/0'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0'", 1), "m/44'/397'/0'/0'/1'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/2'/0'", 1), "m/44'/397'/2'/0'/1'")
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0", 0), null)
  assert.equal(composeLedgerNearDerivationPath(" 44'/397'/0'/0'", 0), null)
})

it('rejects ambiguous and overflowing paths before device access', () => {
  for (const path of [
    "m/44'/60'/0'/0/03",
    "m/44'/60'/2147483648'/0/0",
    "m/44'/60'/0'/2147483648",
    "m/44'/60'/0'/3/9",
    "m/44'/60'/0'/1/01",
    "m/44'/60'/0'/1/2147483648"
  ]) {
    assert.throws(() => validateLedgerEvmSigningPath(path))
    assert.throws(() => hardwareIncognitoPath(path))
  }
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
  assert.equal(composeLedgerNearDerivationPath("44'/397'/0'/0'", 0x80000000), null)
})
