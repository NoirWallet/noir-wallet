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
  assert.equal('alignedIndex' in accounts[0], false)
  assert.deepEqual(
    accounts.map(account => account.accountIndex),
    [1, 5, 6]
  )
})

it('stores a bound 64-hex account as nearAccountId and keeps the derived address', () => {
  const bound = 'cd'.repeat(32)
  const selected = ledgerNearFanOutSelection([IMPLICIT, bound])
  assert.ok(selected)
  const accounts = ledgerNearAccountFanOut({
    confirmed,
    logicalAccountIndex: 1,
    occupiedIndexes: [0],
    selectedAccountIds: selected
  })
  assert.equal('nearAccountId' in accounts[0], false)
  assert.equal(accounts[0].address, IMPLICIT)
  assert.equal(accounts[1].address, IMPLICIT)
  assert.equal(accounts[1].nearAccountId, bound)
})

it('copies the stored aligned index onto every NEAR account from one device path', () => {
  for (const alignedIndex of [0, 10]) {
    const accounts = ledgerNearAccountFanOut({
      confirmed: { ...confirmed, alignedIndex },
      logicalAccountIndex: 1,
      occupiedIndexes: [0, 4],
      selectedAccountIds: [IMPLICIT, 'bob.near', 'alice.near']
    })
    assert.deepEqual(
      accounts.map(account => account.alignedIndex),
      [alignedIndex, alignedIndex, alignedIndex]
    )
  }
})
