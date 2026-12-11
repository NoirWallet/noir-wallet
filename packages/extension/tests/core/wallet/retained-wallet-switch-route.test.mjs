import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retainedWalletSwitchRoute } from '../../../src/core/wallet/retained-wallet-switch-route'

const walletAccountIds = ['zcash-account']
const snapshotAccounts = [{ keyDomainId: 'wallet-1', id: 'near-account' }]

test('routes a wallet-store account to the zcash store', () => {
  assert.equal(
    retainedWalletSwitchRoute({
      walletAccountIds,
      snapshotAccounts,
      walletId: 'wallet-1',
      accountId: 'zcash-account'
    }),
    'zcash-store'
  )
})

test('routes a snapshot-only account to storage v2', () => {
  assert.equal(
    retainedWalletSwitchRoute({
      walletAccountIds,
      snapshotAccounts,
      walletId: 'wallet-1',
      accountId: 'near-account'
    }),
    'storage-v2'
  )
})

test('rejects a missing account and an account from another wallet', () => {
  assert.throws(
    () =>
      retainedWalletSwitchRoute({
        walletAccountIds,
        snapshotAccounts,
        walletId: 'wallet-1',
        accountId: 'missing-account'
      }),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'Account not found')
      return true
    }
  )
  assert.throws(
    () =>
      retainedWalletSwitchRoute({
        walletAccountIds,
        snapshotAccounts: [{ keyDomainId: 'other-wallet', id: 'near-account' }],
        walletId: 'wallet-1',
        accountId: 'near-account'
      }),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, 'Account not found')
      return true
    }
  )
})
