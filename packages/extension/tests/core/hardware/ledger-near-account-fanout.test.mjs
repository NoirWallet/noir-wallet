import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  ledgerNearAccountFanOut,
  ledgerNearFanOutSelection
} from '../../../src/core/wallet/ledger-near-account-fanout.ts'

const IMPLICIT = 'ab'.repeat(32)
const confirmed = {
  family: 'near',
  accountIndex: 9,
  derivationPath: "m/44'/397'/0'/0'/4'",
  publicKey: 'ed25519:11111111111111111111111111111111',
  address: IMPLICIT
}

it('returns no selection for an empty NEAR account list', () => {
  assert.equal(ledgerNearFanOutSelection([]), null)
  const selected = ledgerNearFanOutSelection([IMPLICIT, 'bob.near'])
  assert.deepEqual(selected, [IMPLICIT, 'bob.near'])
})

it('gives each selected NEAR account the next index without filling holes', () => {
  const selected = ledgerNearFanOutSelection([IMPLICIT, 'bob.near', 'alice.near'])
  assert.ok(selected)
  const accounts = ledgerNearAccountFanOut({
    confirmed,
    logicalAccountIndex: 1,
    occupiedIndexes: [0, 4],
    selectedAccountIds: selected
  })
  assert.deepEqual(
    accounts.map(account => ({
      accountIndex: account.accountIndex,
      derivationPath: account.derivationPath,
      publicKey: account.publicKey,
      address: account.address,
      ...('nearAccountId' in account ? { nearAccountId: account.nearAccountId } : {})
    })),
    [
      {
        accountIndex: 1,
        derivationPath: confirmed.derivationPath,
        publicKey: confirmed.publicKey,
        address: IMPLICIT
      },
      {
        accountIndex: 5,
        derivationPath: confirmed.derivationPath,
        publicKey: confirmed.publicKey,
        address: IMPLICIT,
        nearAccountId: 'bob.near'
      },
      {
        accountIndex: 6,
        derivationPath: confirmed.derivationPath,
        publicKey: confirmed.publicKey,
        address: IMPLICIT,
        nearAccountId: 'alice.near'
      }
    ]
  )
  assert.equal('nearAccountId' in accounts[0], false)
  assert.deepEqual(
    accounts.map(account => account.accountIndex),
    [1, 5, 6]
  )
})
