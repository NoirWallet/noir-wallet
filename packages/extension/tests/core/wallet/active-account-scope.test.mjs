import {resolveEffectiveAccountNetworks} from '../../../src/services/account/account-networks-client.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveEffectiveActiveAccountIdentity } from '../../../src/core/accounts/active-account-identity'
import { shouldSkipAccountListSwitch } from '../../../src/popup/pages/account/list/utils/account-switch'

test('prefers the persisted wallet pointer while a native account catalog is stale', () => {
  assert.deepEqual(
    resolveEffectiveActiveAccountIdentity({
      currentWalletId: 'wallet-current',
      currentAccountId: 'account-current',
      nativeAccount: {
        walletId: 'wallet-stale',
        accountId: 'account-stale'
      }
    }),
    { walletId: 'wallet-current', accountId: 'account-current' }
  )
})

test('falls back to the native account for Storage V2-only wallets', () => {
  assert.deepEqual(
    resolveEffectiveActiveAccountIdentity({
      currentWalletId: null,
      currentAccountId: null,
      nativeAccount: {
        walletId: 'wallet-native',
        accountId: 'account-native'
      }
    }),
    { walletId: 'wallet-native', accountId: 'account-native' }
  )
})

test('account list skips switch only when store and catalog both point at the click target', () => {
  const ledger = { walletId: 'wallet-ledger', accountId: 'account-ledger' }
  const previous = { walletId: 'wallet-previous', accountId: 'account-previous' }
  assert.equal(
    shouldSkipAccountListSwitch({
      currentWalletId: ledger.walletId,
      currentAccountId: ledger.accountId,
      catalogActive: ledger,
      target: ledger
    }),
    true
  )
  assert.equal(
    shouldSkipAccountListSwitch({
      currentWalletId: ledger.walletId,
      currentAccountId: ledger.accountId,
      catalogActive: previous,
      target: ledger
    }),
    false
  )
  assert.equal(
    shouldSkipAccountListSwitch({
      currentWalletId: null,
      currentAccountId: null,
      catalogActive: previous,
      target: previous
    }),
    true
  )
})

test('account networks follow the retained selection when the catalog marks a different account active', () => {
  const accounts = [
    { walletId: 'wallet-retained', accountId: 'account-retained', active: false },
    { walletId: 'wallet-native', accountId: 'account-native', active: true }
  ]
  assert.equal(
    resolveEffectiveAccountNetworks(accounts, 'wallet-retained', 'account-retained'),
    accounts[0]
  )
  assert.equal(resolveEffectiveAccountNetworks(accounts, null, null), accounts[1])
  assert.equal(resolveEffectiveAccountNetworks(accounts, 'wallet-missing', 'account-missing'), null)
})
