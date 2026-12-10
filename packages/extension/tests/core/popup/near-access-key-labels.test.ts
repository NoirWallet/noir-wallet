import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  NEAR_ACCESS_KEY_LABEL_MAX_LENGTH,
  nearAccessKeyLabelsFor,
  normalizeNearAccessKeyLabel,
  parseNearAccessKeyLabelFile,
  pruneNearAccessKeyLabelFile,
  pruneStoredNearAccessKeyLabels,
  saveNearAccessKeyLabel,
  withNearAccessKeyLabel,
  type NearAccessKeyLabelFile,
  type NearAccessKeyLabelStorage
} from '@/popup/pages/near/access-keys/access-key-labels'

const mainnet = { network: 'mainnet', walletId: 'wallet-1', accountId: 'account-1' }
const testnet = { network: 'testnet', walletId: 'wallet-1', accountId: 'account-1' }
const emptyFile: NearAccessKeyLabelFile = { version: 1, accounts: {} }

test('a key label trims, drops blank values, and keeps at most 24 characters', () => {
  assert.equal(normalizeNearAccessKeyLabel('   '), null)
  assert.equal(normalizeNearAccessKeyLabel('\n\n'), null)
  assert.equal(normalizeNearAccessKeyLabel('  Trading key \n '), 'Trading key')
  const exact = 'a'.repeat(NEAR_ACCESS_KEY_LABEL_MAX_LENGTH)
  assert.equal(normalizeNearAccessKeyLabel(exact), exact)
  assert.equal(normalizeNearAccessKeyLabel(`${exact}extra`), exact)
})

test('saving a label stays on one account and an empty value removes it', () => {
  const saved = withNearAccessKeyLabel(emptyFile, mainnet, 'ed25519:one', 'Trading')
  const other = withNearAccessKeyLabel(saved, testnet, 'ed25519:one', 'Test')
  assert.equal(nearAccessKeyLabelsFor(other, mainnet)['ed25519:one'], 'Trading')
  assert.equal(nearAccessKeyLabelsFor(other, testnet)['ed25519:one'], 'Test')

  const cleared = withNearAccessKeyLabel(other, mainnet, 'ed25519:one', null)
  assert.equal(nearAccessKeyLabelsFor(cleared, mainnet)['ed25519:one'], undefined)
  assert.equal(nearAccessKeyLabelsFor(cleared, testnet)['ed25519:one'], 'Test')
  assert.equal(Object.keys(cleared.accounts).length, 1)
})

test('pruning drops keys that left the account and leaves other accounts', () => {
  const file = withNearAccessKeyLabel(
    withNearAccessKeyLabel(emptyFile, mainnet, 'ed25519:kept', 'Kept'),
    mainnet,
    'ed25519:gone',
    'Gone'
  )
  const withTestnet = withNearAccessKeyLabel(file, testnet, 'ed25519:gone', 'Still there')
  const unchanged = pruneNearAccessKeyLabelFile(withTestnet, mainnet, [
    'ed25519:kept',
    'ed25519:gone'
  ])
  assert.equal(unchanged, withTestnet)

  const pruned = pruneNearAccessKeyLabelFile(withTestnet, mainnet, ['ed25519:kept'])
  assert.deepEqual(nearAccessKeyLabelsFor(pruned, mainnet), { 'ed25519:kept': 'Kept' })
  assert.equal(nearAccessKeyLabelsFor(pruned, testnet)['ed25519:gone'], 'Still there')
})

test('stored labels ignore a bad file and round-trip through storage', async () => {
  assert.deepEqual(parseNearAccessKeyLabelFile({ version: 2, accounts: {} }), emptyFile)
  assert.deepEqual(nearAccessKeyLabelsFor(parseNearAccessKeyLabelFile(null), mainnet), {})

  let current: unknown = null
  const storage: NearAccessKeyLabelStorage = {
    async get() {
      return current
    },
    async set(value) {
      current = value
    }
  }
  const saved = await saveNearAccessKeyLabel(
    mainnet,
    'ed25519:one',
    `  ${'a'.repeat(30)}  `,
    storage
  )
  assert.equal(saved['ed25519:one'], 'a'.repeat(NEAR_ACCESS_KEY_LABEL_MAX_LENGTH))

  const cleared = await saveNearAccessKeyLabel(mainnet, 'ed25519:one', '   ', storage)
  assert.deepEqual(cleared, {})

  await saveNearAccessKeyLabel(mainnet, 'ed25519:kept', 'Kept', storage)
  await saveNearAccessKeyLabel(mainnet, 'ed25519:gone', 'Gone', storage)
  await pruneStoredNearAccessKeyLabels(mainnet, ['ed25519:kept'], storage)
  assert.deepEqual(nearAccessKeyLabelsFor(parseNearAccessKeyLabelFile(current), mainnet), {
    'ed25519:kept': 'Kept'
  })
})
