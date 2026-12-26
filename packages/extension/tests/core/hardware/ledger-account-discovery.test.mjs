import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  ledgerCandidateIsRegistered,
  ledgerCandidatePaths,
  ledgerPickerRowRegistered
} from '../../../src/services/hardware/ledger-account-discovery-model.ts'

it('pages independent device paths and preserves Ledger Live versus legacy addresses', () => {
  assert.deepEqual(ledgerCandidatePaths('evm', 'ledger-live', 5, 'mainnet'), [
    "m/44'/60'/5'/0/0",
    "m/44'/60'/6'/0/0",
    "m/44'/60'/7'/0/0",
    "m/44'/60'/8'/0/0",
    "m/44'/60'/9'/0/0"
  ])
  assert.equal(ledgerCandidatePaths('evm', 'standard', 5, 'mainnet')[0], "m/44'/60'/0'/0/5")
  assert.equal(ledgerCandidatePaths('evm', 'legacy', 5, 'mainnet')[0], "m/44'/60'/0'/5")
  assert.equal(ledgerCandidatePaths('near', 'standard', 2, 'mainnet')[0], "m/44'/397'/0'/0'/2'")
  assert.equal(
    ledgerCandidatePaths('near', 'standard', 0, 'mainnet', {
      templateId: 'near',
      account: 2
    })[4],
    "m/44'/397'/2'/0'/4'"
  )
  assert.deepEqual(
    ledgerCandidatePaths('near', 'standard', 0, 'mainnet', undefined, undefined, {
      heldIndex: 10,
      paging: 'follower'
    }),
    [
      "m/44'/397'/0'/0'/10'",
      "m/44'/397'/1'/0'/10'",
      "m/44'/397'/2'/0'/10'",
      "m/44'/397'/3'/0'/10'",
      "m/44'/397'/4'/0'/10'"
    ]
  )
  assert.equal(
    ledgerCandidatePaths('near', 'standard', 5, 'mainnet', undefined, undefined, {
      heldIndex: 10,
      paging: 'follower'
    })[0],
    "m/44'/397'/5'/0'/10'"
  )
  assert.throws(() => ledgerCandidatePaths('near', 'noir', 2, 'mainnet'))
  assert.deepEqual(ledgerCandidatePaths('evm', 'standard', 2147483645, 'mainnet'), [
    "m/44'/60'/0'/0/2147483645",
    "m/44'/60'/0'/0/2147483646",
    "m/44'/60'/0'/0/2147483647"
  ])
  assert.deepEqual(ledgerCandidatePaths('near', 'standard', 2147483645, 'mainnet'), [
    "m/44'/397'/0'/0'/2147483645'",
    "m/44'/397'/0'/0'/2147483646'",
    "m/44'/397'/0'/0'/2147483647'"
  ])
  assert.equal(ledgerCandidatePaths('bitcoin', 'standard', 8, 'testnet')[0], "m/84'/1'/8'")
  assert.deepEqual(ledgerCandidatePaths('solana', 'root', 0, 'mainnet'), ["m/44'/501'"])
  assert.throws(() => ledgerCandidatePaths('solana', 'root', 1, 'mainnet'))
  assert.throws(() => ledgerCandidatePaths('bitcoin', 'ledger-live', 0, 'mainnet'))
  assert.throws(() => ledgerCandidatePaths('evm', 'standard', 0x80000000, 'mainnet'))
  assert.equal(ledgerCandidatePaths('evm', 'standard', 0x7fffffff, 'mainnet').length, 1)
  assert.deepEqual(ledgerCandidatePaths('zcash', 'standard', 0, 'mainnet'), [
    "m/32'/133'/0'",
    "m/32'/133'/1'",
    "m/32'/133'/2'",
    "m/32'/133'/3'",
    "m/32'/133'/4'"
  ])
  assert.equal(ledgerCandidatePaths('zcash', 'standard', 2, 'testnet')[0], "m/32'/1'/2'")
})

it('pages the EVM field selected by the mode and keeps the other field', () => {
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'ledger-live', 20, 'mainnet', undefined, {
      held: 0,
      paging: 'free'
    }),
    [
      "m/44'/60'/20'/0/0",
      "m/44'/60'/21'/0/0",
      "m/44'/60'/22'/0/0",
      "m/44'/60'/23'/0/0",
      "m/44'/60'/24'/0/0"
    ]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'ledger-live', 20, 'mainnet', undefined, {
      held: 3,
      paging: 'free'
    }),
    [
      "m/44'/60'/20'/0/3",
      "m/44'/60'/21'/0/3",
      "m/44'/60'/22'/0/3",
      "m/44'/60'/23'/0/3",
      "m/44'/60'/24'/0/3"
    ]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'standard', 20, 'mainnet', undefined, {
      held: 4,
      paging: 'free'
    }),
    [
      "m/44'/60'/4'/0/20",
      "m/44'/60'/4'/0/21",
      "m/44'/60'/4'/0/22",
      "m/44'/60'/4'/0/23",
      "m/44'/60'/4'/0/24"
    ]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'legacy', 5, 'mainnet', undefined, { held: 2, paging: 'free' }),
    ["m/44'/60'/2'/5", "m/44'/60'/2'/6", "m/44'/60'/2'/7", "m/44'/60'/2'/8", "m/44'/60'/2'/9"]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'ledger-live', 0, 'mainnet', undefined, {
      held: 7,
      paging: 'follower'
    }),
    [
      "m/44'/60'/7'/0/0",
      "m/44'/60'/7'/0/1",
      "m/44'/60'/7'/0/2",
      "m/44'/60'/7'/0/3",
      "m/44'/60'/7'/0/4"
    ]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'standard', 0, 'mainnet', undefined, {
      held: 7,
      paging: 'follower'
    }),
    [
      "m/44'/60'/0'/0/7",
      "m/44'/60'/1'/0/7",
      "m/44'/60'/2'/0/7",
      "m/44'/60'/3'/0/7",
      "m/44'/60'/4'/0/7"
    ]
  )
  assert.deepEqual(
    ledgerCandidatePaths('evm', 'legacy', 0, 'mainnet', undefined, { held: 7, paging: 'follower' }),
    ["m/44'/60'/0'/7", "m/44'/60'/1'/7", "m/44'/60'/2'/7", "m/44'/60'/3'/7", "m/44'/60'/4'/7"]
  )
})

it('marks an existing device root as registered across logical account indexes and separates networks', () => {
  const account = {
    family: 'bitcoin',
    accountIndex: 0,
    derivationPath: "m/84'/0'/8'",
    network: 'mainnet'
  }
  const existing = { schemaVersion: 3, accountExport: { accounts: [account] } }
  assert.equal(ledgerCandidateIsRegistered({ ...account, accountIndex: 2 }, existing), true)
  assert.equal(
    ledgerCandidateIsRegistered({ ...account, derivationPath: "m/84'/0'/9'" }, existing),
    false
  )
  assert.equal(ledgerCandidateIsRegistered({ ...account, network: 'testnet' }, existing), false)

  const near = {
    family: 'near',
    accountIndex: 0,
    derivationPath: "m/44'/397'/0'/0'/2'",
    publicKey: 'ed25519:key',
    address: 'implicit.near'
  }
  const storedNear = { schemaVersion: 3, accountExport: { accounts: [near] } }
  assert.equal(ledgerCandidateIsRegistered(near, storedNear), true)
  assert.equal(ledgerPickerRowRegistered(near, storedNear), false)
  assert.equal(ledgerPickerRowRegistered(account, existing), true)
})
