import assert from 'node:assert/strict'
import test from 'node:test'
import {
  commitAccountMetadataDeletion,
  completeLegacyPendingCleanup,
  completeAccountMetadataDeletion,
  getAccountDeletionRecord,
  getDeletedAccountIndexes,
  getLegacyCleanupAction,
  getLegacyPendingCleanupIds,
  readWalletMetadata,
  writeWalletMetadata
} from '../../../src/lib/wallet-metadata-storage.ts'
import { createAccountDataPersistence } from '../../../src/lib/account-data-persistence.ts'

function mockStorage(t, saved) {
  const originalChrome = globalThis.chrome
  const originalNavigator = globalThis.navigator
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          return Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys]).map(key => [key, saved.get(key)])
          )
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) saved.set(key, structuredClone(value))
        }
      }
    }
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_name, operation) => operation() } }
  })
  t.after(() => {
    globalThis.chrome = originalChrome
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator
    })
  })
}

test('legacy cleanup only releases a valid wallet or completes a confirmed deletion', async t => {
  const retained = { id: 'retained', derivationIndex: 0 }
  const wallet = { id: 'active', accounts: [retained] }
  const saved = new Map([
    ['wallet_cleanup_pending_ids', ['deleted', 'active', 'missing']],
    ['wallet_deleted_ids', ['deleted']],
    ['wallet_deleted_account_keys', ['mainnet_active_removed']],
    ['seed_active', { ciphertext: 'unchanged' }],
    ['wallet_state', { state: { wallets: [wallet] } }]
  ])
  mockStorage(t, saved)
  assert.equal(await getLegacyCleanupAction('deleted'), 'complete')
  assert.equal(await getLegacyCleanupAction('missing'), null)
  for (const accounts of [
    [],
    [{ ...retained, derivationIndex: -1 }],
    [retained, { id: 'duplicate', derivationIndex: 0 }],
    [retained, { id: 'removed', derivationIndex: 1 }]
  ]) {
    wallet.accounts = accounts
    assert.equal(await getLegacyCleanupAction('active'), null)
  }
  saved.set('wallet_deleted_ids', ['deleted', 'active'])
  wallet.accounts = []
  assert.equal(await getLegacyCleanupAction('active'), null)
  wallet.accounts = [retained]
  assert.equal(await getLegacyCleanupAction('active'), null)
  saved.set('wallet_deleted_ids', ['deleted'])
  assert.equal(await getLegacyCleanupAction('active'), 'unblock')
  const expected = structuredClone(saved)
  expected.set('wallet_cleanup_pending_ids', ['deleted', 'missing'])
  await completeLegacyPendingCleanup('active')
  assert.deepEqual(saved, expected)
  assert.deepEqual(await getLegacyPendingCleanupIds(), new Set(['deleted', 'missing']))
  assert.equal(await getLegacyCleanupAction('active'), null)
})

test('deleted account stays absent after a stale wallet metadata write', async t => {
  const saved = new Map()
  mockStorage(t, saved)

  const old = {
    version: 1,
    state: {
      wallets: [
        {
          id: 'wallet-1',
          createdAt: 1,
          seedPhraseKey: 'seed_wallet-1',
          accounts: [
            { id: 'removed', derivationIndex: 0 },
            { id: 'retained', derivationIndex: 1 }
          ]
        }
      ],
      currentWalletId: 'wallet-1',
      currentAccountId: 'removed',
      accountDisplayNames: { 'wallet-1_removed': 'Old', 'wallet-1_retained': 'Keep' }
    }
  }
  await writeWalletMetadata(old)
  await commitAccountMetadataDeletion('wallet-1', 'removed', 'mainnet', 0, 'generation-1')
  await writeWalletMetadata(old)

  const current = await readWalletMetadata()
  assert.deepEqual(
    current.state.wallets[0].accounts.map(account => account.id),
    ['retained']
  )
  assert.equal(current.state.currentAccountId, 'retained')
  assert.deepEqual(current.state.accountDisplayNames, { 'wallet-1_retained': 'Keep' })
  assert.deepEqual(await getAccountDeletionRecord('wallet-1', 'removed', 'mainnet'), {
    derivationIndex: 0,
    credentialGenerationId: 'generation-1'
  })
  saved.set('wallet_pending_account_cleanup', { 'mainnet_wallet-1_removed': 0 })
  assert.deepEqual(await getAccountDeletionRecord('wallet-1', 'removed', 'mainnet'), {
    derivationIndex: 0
  })
  assert.deepEqual(await getDeletedAccountIndexes('wallet-1'), [0])
  await completeAccountMetadataDeletion('wallet-1', 'removed', 'mainnet')
  assert.equal(await getAccountDeletionRecord('wallet-1', 'removed', 'mainnet'), null)
  assert.deepEqual(await getDeletedAccountIndexes('wallet-1'), [0])

  await assert.rejects(
    commitAccountMetadataDeletion('wallet-1', 'retained', 'testnet', 1),
    /last account/
  )
  assert.deepEqual(await readWalletMetadata(), current)
  assert.deepEqual(await getDeletedAccountIndexes('wallet-1'), [0])
})

test('a queued background write cannot restore tombstoned account data', async () => {
  let disk = {
    version: 3,
    state: { balances: {}, syncStates: {}, portfolioValues: {} }
  }
  const deleted = new Set()
  const persistence = createAccountDataPersistence('background', 3, {
    read: async () => structuredClone(disk),
    write: async value => {
      disk = structuredClone(value)
    },
    remove: async () => {},
    withLock: operation => operation(),
    isAccountActive: async () => true,
    isEntryDeleted: async key => deleted.has(key),
    migrate: state => state
  })
  await persistence.getItem('account_data')
  deleted.add('mainnet_wallet-1_removed')
  await persistence.setItem('account_data', {
    version: 3,
    state: {
      balances: { 'mainnet_wallet-1_removed': { total: '1' } },
      syncStates: {},
      portfolioValues: { 'mainnet_wallet-1_removed': { totalUsd: '2', updatedAt: 2 } }
    }
  })
  assert.deepEqual(disk.state, { balances: {}, syncStates: {}, portfolioValues: {} })
})
