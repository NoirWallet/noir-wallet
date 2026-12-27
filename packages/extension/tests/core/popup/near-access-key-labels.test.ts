import {
  deleteStoredNearAccessKeyLabelsForWallet,
  pruneStoredNearAccessKeyLabels,
  saveNearAccessKeyLabel
} from '@/infrastructure/chains/near/access-keys/label-storage'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  NEAR_ACCESS_KEY_LABEL_MAX_LENGTH,
  deleteNearAccessKeyLabelsForAccount,
  deleteNearAccessKeyLabelsForWallet,
  ensureNearAccessKeyOrdinals,
  nearAccessKeyLabelEntriesFor,
  normalizeNearAccessKeyLabel,
  orderNearAccessKeyPublicKeys,
  parseNearAccessKeyLabelFile,
  pruneNearAccessKeyLabelFile,
  withNearAccessKeyCustomLabel,
  type NearAccessKeyLabelFile,
  type NearAccessKeyLabelStorage
} from '@/core/chains/near/access-keys/labels'

const mainnet = { network: 'mainnet', walletId: 'wallet-1', accountId: 'account-1' }
const testnet = { network: 'testnet', walletId: 'wallet-1', accountId: 'account-1' }
const otherWallet = { network: 'mainnet', walletId: 'wallet-2', accountId: 'account-1' }
const emptyFile: NearAccessKeyLabelFile = { version: 2, accounts: {} }

test('a key label trims, drops blank values, and keeps at most 24 characters', () => {
  assert.equal(normalizeNearAccessKeyLabel('   '), null)
  assert.equal(normalizeNearAccessKeyLabel('\n\n'), null)
  assert.equal(normalizeNearAccessKeyLabel('  Trading key \n '), 'Trading key')
  const exact = 'a'.repeat(NEAR_ACCESS_KEY_LABEL_MAX_LENGTH)
  assert.equal(normalizeNearAccessKeyLabel(exact), exact)
  assert.equal(normalizeNearAccessKeyLabel(`${exact}extra`), exact)
})

test('a custom label stays on one account and clearing it keeps the ordinal', () => {
  const saved = withNearAccessKeyCustomLabel(emptyFile, mainnet, 'ed25519:one', 'Trading')
  const numbered = ensureNearAccessKeyOrdinals(saved, mainnet, ['ed25519:one'])
  const other = withNearAccessKeyCustomLabel(numbered, testnet, 'ed25519:one', 'Test')
  assert.equal(nearAccessKeyLabelEntriesFor(other, mainnet)['ed25519:one']?.custom, 'Trading')
  assert.equal(nearAccessKeyLabelEntriesFor(other, mainnet)['ed25519:one']?.ordinal, 1)
  assert.equal(nearAccessKeyLabelEntriesFor(other, testnet)['ed25519:one']?.custom, 'Test')

  const cleared = withNearAccessKeyCustomLabel(other, mainnet, 'ed25519:one', null)
  assert.equal(nearAccessKeyLabelEntriesFor(cleared, mainnet)['ed25519:one']?.custom, undefined)
  assert.equal(nearAccessKeyLabelEntriesFor(cleared, mainnet)['ed25519:one']?.ordinal, 1)
  assert.equal(nearAccessKeyLabelEntriesFor(cleared, testnet)['ed25519:one']?.custom, 'Test')
})

test('ordinals stay on their public keys when the list order changes', () => {
  const created = ensureNearAccessKeyOrdinals(emptyFile, mainnet, [
    'ed25519:primary',
    'ed25519:other'
  ])
  const reordered = ensureNearAccessKeyOrdinals(created, mainnet, [
    'ed25519:other',
    'ed25519:primary'
  ])
  assert.equal(reordered, created)
  assert.equal(nearAccessKeyLabelEntriesFor(created, mainnet)['ed25519:primary']?.ordinal, 1)
  assert.equal(nearAccessKeyLabelEntriesFor(created, mainnet)['ed25519:other']?.ordinal, 2)

  const added = ensureNearAccessKeyOrdinals(created, mainnet, [
    'ed25519:other',
    'ed25519:primary',
    'ed25519:added'
  ])
  assert.equal(nearAccessKeyLabelEntriesFor(added, mainnet)['ed25519:added']?.ordinal, 3)
  assert.equal(nearAccessKeyLabelEntriesFor(added, mainnet)['ed25519:primary']?.ordinal, 1)
})

test('revoking a key does not reuse its number', () => {
  const file = ensureNearAccessKeyOrdinals(emptyFile, mainnet, ['ed25519:one', 'ed25519:two'])
  const pruned = pruneNearAccessKeyLabelFile(file, mainnet, ['ed25519:one'])
  const added = ensureNearAccessKeyOrdinals(pruned, mainnet, ['ed25519:one', 'ed25519:three'])
  assert.equal(nearAccessKeyLabelEntriesFor(added, mainnet)['ed25519:one']?.ordinal, 1)
  assert.equal(nearAccessKeyLabelEntriesFor(added, mainnet)['ed25519:three']?.ordinal, 3)
  assert.equal(nearAccessKeyLabelEntriesFor(added, mainnet)['ed25519:two'], undefined)
})

test('a version 1 custom label stays on its public key and then receives an ordinal', () => {
  const parsed = parseNearAccessKeyLabelFile({
    version: 1,
    accounts: {
      [`${mainnet.network}\u0000${mainnet.walletId}\u0000${mainnet.accountId}`]: {
        'ed25519:one': 'Trading'
      }
    }
  })
  assert.equal(nearAccessKeyLabelEntriesFor(parsed, mainnet)['ed25519:one']?.custom, 'Trading')
  assert.equal(nearAccessKeyLabelEntriesFor(parsed, mainnet)['ed25519:one']?.ordinal, undefined)
  const numbered = ensureNearAccessKeyOrdinals(parsed, mainnet, ['ed25519:two', 'ed25519:one'])
  assert.equal(nearAccessKeyLabelEntriesFor(numbered, mainnet)['ed25519:two']?.ordinal, 1)
  assert.equal(nearAccessKeyLabelEntriesFor(numbered, mainnet)['ed25519:one']?.ordinal, 2)
  assert.equal(nearAccessKeyLabelEntriesFor(numbered, mainnet)['ed25519:one']?.custom, 'Trading')
})

test('deleting a wallet removes its labels on both networks and leaves the other wallet', () => {
  const file = ensureNearAccessKeyOrdinals(
    ensureNearAccessKeyOrdinals(
      ensureNearAccessKeyOrdinals(emptyFile, mainnet, ['ed25519:one']),
      testnet,
      ['ed25519:one']
    ),
    otherWallet,
    ['ed25519:one']
  )
  const removed = deleteNearAccessKeyLabelsForWallet(file, 'wallet-1')
  assert.deepEqual(nearAccessKeyLabelEntriesFor(removed, mainnet), {})
  assert.deepEqual(nearAccessKeyLabelEntriesFor(removed, testnet), {})
  assert.equal(nearAccessKeyLabelEntriesFor(removed, otherWallet)['ed25519:one']?.ordinal, 1)

  const accountOnly = deleteNearAccessKeyLabelsForAccount(file, 'wallet-1', 'account-1')
  assert.deepEqual(nearAccessKeyLabelEntriesFor(accountOnly, mainnet), {})
  assert.deepEqual(nearAccessKeyLabelEntriesFor(accountOnly, testnet), {})
  assert.equal(nearAccessKeyLabelEntriesFor(accountOnly, otherWallet)['ed25519:one']?.ordinal, 1)
})

test('label order follows primary, then on-device added time, then absent keys', () => {
  assert.deepEqual(
    orderNearAccessKeyPublicKeys([
      {
        publicKey: 'ed25519:later',
        primary: false,
        addedAt: 200,
        onDevice: true,
        createdBlock: null,
        ordinal: null
      },
      {
        publicKey: 'ed25519:absent',
        primary: false,
        addedAt: null,
        onDevice: false,
        createdBlock: null,
        ordinal: null
      },
      {
        publicKey: 'ed25519:primary',
        primary: true,
        addedAt: 300,
        onDevice: true,
        createdBlock: null,
        ordinal: null
      },
      {
        publicKey: 'ed25519:early',
        primary: false,
        addedAt: 50,
        onDevice: true,
        createdBlock: null,
        ordinal: null
      }
    ]),
    ['ed25519:primary', 'ed25519:early', 'ed25519:later', 'ed25519:absent']
  )
})

test('absent keys with no ordinal follow created block, and a missing block stays last', () => {
  assert.deepEqual(
    orderNearAccessKeyPublicKeys([
      {
        publicKey: 'ed25519:unknown-a',
        primary: false,
        addedAt: null,
        onDevice: false,
        createdBlock: null,
        ordinal: null
      },
      {
        publicKey: 'ed25519:later',
        primary: false,
        addedAt: null,
        onDevice: false,
        createdBlock: 40,
        ordinal: null
      },
      {
        publicKey: 'ed25519:unknown-b',
        primary: false,
        addedAt: null,
        onDevice: false,
        createdBlock: null,
        ordinal: null
      },
      {
        publicKey: 'ed25519:early',
        primary: false,
        addedAt: null,
        onDevice: false,
        createdBlock: 10,
        ordinal: null
      }
    ]),
    ['ed25519:early', 'ed25519:later', 'ed25519:unknown-a', 'ed25519:unknown-b']
  )
})

test('a stored ordinal beats created block, and an unnumbered key follows numbered keys', () => {
  assert.deepEqual(
    orderNearAccessKeyPublicKeys([
      {
        publicKey: 'ed25519:unnumbered',
        primary: false,
        addedAt: 1,
        onDevice: false,
        createdBlock: 1,
        ordinal: null
      },
      {
        publicKey: 'ed25519:third',
        primary: false,
        addedAt: 1,
        onDevice: false,
        createdBlock: 1,
        ordinal: 3
      },
      {
        publicKey: 'ed25519:first',
        primary: false,
        addedAt: 9,
        onDevice: false,
        createdBlock: 90,
        ordinal: 1
      }
    ]),
    ['ed25519:first', 'ed25519:third', 'ed25519:unnumbered']
  )
})

test('pruning drops keys that left the account and leaves other accounts', () => {
  const file = ensureNearAccessKeyOrdinals(emptyFile, mainnet, ['ed25519:kept', 'ed25519:gone'])
  const named = withNearAccessKeyCustomLabel(file, mainnet, 'ed25519:kept', 'Kept')
  const withTestnet = withNearAccessKeyCustomLabel(
    ensureNearAccessKeyOrdinals(named, testnet, ['ed25519:gone']),
    testnet,
    'ed25519:gone',
    'Still there'
  )
  const unchanged = pruneNearAccessKeyLabelFile(withTestnet, mainnet, [
    'ed25519:kept',
    'ed25519:gone'
  ])
  assert.equal(unchanged, withTestnet)

  const pruned = pruneNearAccessKeyLabelFile(withTestnet, mainnet, ['ed25519:kept'])
  assert.equal(nearAccessKeyLabelEntriesFor(pruned, mainnet)['ed25519:kept']?.custom, 'Kept')
  assert.equal(nearAccessKeyLabelEntriesFor(pruned, mainnet)['ed25519:gone'], undefined)
  assert.equal(nearAccessKeyLabelEntriesFor(pruned, testnet)['ed25519:gone']?.custom, 'Still there')
})

test('stored labels ignore a bad file and round-trip through storage', async () => {
  assert.deepEqual(parseNearAccessKeyLabelFile({ version: 3, accounts: {} }), emptyFile)
  assert.deepEqual(nearAccessKeyLabelEntriesFor(parseNearAccessKeyLabelFile(null), mainnet), {})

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
  assert.equal(saved['ed25519:one']?.custom, 'a'.repeat(NEAR_ACCESS_KEY_LABEL_MAX_LENGTH))

  const cleared = await saveNearAccessKeyLabel(mainnet, 'ed25519:one', '   ', storage)
  assert.deepEqual(cleared, {})

  await saveNearAccessKeyLabel(mainnet, 'ed25519:kept', 'Kept', storage)
  await saveNearAccessKeyLabel(mainnet, 'ed25519:gone', 'Gone', storage)
  await pruneStoredNearAccessKeyLabels(mainnet, ['ed25519:kept'], storage)
  assert.equal(
    nearAccessKeyLabelEntriesFor(parseNearAccessKeyLabelFile(current), mainnet)['ed25519:kept']
      ?.custom,
    'Kept'
  )
  assert.equal(
    nearAccessKeyLabelEntriesFor(parseNearAccessKeyLabelFile(current), mainnet)['ed25519:gone'],
    undefined
  )

  await deleteStoredNearAccessKeyLabelsForWallet('wallet-1', storage)
  assert.deepEqual(nearAccessKeyLabelEntriesFor(parseNearAccessKeyLabelFile(current), mainnet), {})
})
