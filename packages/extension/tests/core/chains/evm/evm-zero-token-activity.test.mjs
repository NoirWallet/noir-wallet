import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isZeroValueEvmTokenActivity,
  mapEvmIndexedActivity
} from '../../../../src/infrastructure/chains/evm/evm-indexed-activity.ts'
import {
  createCachedEvmActivityHistorySource,
  createCachedEvmHistoryBatchSource,
  createCachedOnlyEvmActivityHistorySource
} from '../../../../src/infrastructure/chains/evm/evm-cached-history-source.ts'

const chainId = 'eip155:42161'
const address = `0x${'1'.repeat(40)}`
const recipient = `0x${'2'.repeat(40)}`
const tokenContract = `0x${'3'.repeat(40)}`
const nativeAssetId = `${chainId}/slip44:60`
const tokenAssetId = `${chainId}/erc20:${tokenContract}`
const scope = {
  keyDomainId: 'keydomain_zero-token-activity',
  accountId: 'account_zero-token-activity'
}
const hash = digit => `0x${digit.repeat(64)}`

function transaction(digit, overrides = {}) {
  return {
    transactionHash: hash(digit),
    blockHash: hash('a'),
    blockHeight: 100,
    confirmations: 2,
    from: address,
    to: tokenContract,
    valueRaw: '0',
    gasPriceRaw: '1',
    gasUsed: '21000',
    nonce: '1',
    timestamp: 1_000,
    failed: false,
    input: '0x12345678',
    ...overrides
  }
}

function tokenTransfer(digit, amountRaw, overrides = {}) {
  return {
    transactionHash: hash(digit),
    blockHash: hash('a'),
    blockHeight: 100,
    confirmations: 2,
    from: address,
    to: recipient,
    amountRaw,
    nonce: '1',
    timestamp: 1_000,
    assetId: tokenAssetId,
    ...overrides
  }
}

function map(normalTransactions, tokenTransfers) {
  return mapEvmIndexedActivity({
    request: { scope, address },
    chainId,
    nativeAssetId,
    normalTransactions,
    tokenTransfers,
    sourcePartial: false
  })
}

function memoryCache(initial) {
  let record = initial
  return {
    repository: {
      read: async () => record,
      write: async value => {
        record = value
      }
    },
    record: () => record
  }
}

function cacheRecord(items) {
  return {
    schemaVersion: 1,
    chainId,
    address,
    scope,
    lastAttemptAt: 1_000,
    successfulSyncAt: 1_000,
    retryAfter: 100_000,
    items
  }
}

test('zero ERC-20 events do not become asset transfers or mask the outer transaction', () => {
  assert.deepEqual(map([], [tokenTransfer('1', '0')]), [])

  const approveInput = `0x095ea7b3${recipient.slice(2).padStart(64, '0')}${'1'.padStart(64, '0')}`
  const approve = map([transaction('2', { input: approveInput })], [tokenTransfer('2', '0')])
  assert.equal(approve.length, 1)
  assert.equal(approve[0].kind, 'approve')
  assert.equal(approve[0].snapshot.primaryAmount, undefined)
  assert.deepEqual(approve[0].snapshot.evmApproval, {
    schemaVersion: 1,
    spender: recipient,
    amountRaw: '1'
  })
  assert.equal(approve[0].snapshot.evm, undefined)
  assert.equal(JSON.stringify(approve[0]).includes(approveInput), false)

  const call = map([transaction('3')], [tokenTransfer('3', '0')])
  assert.equal(call.length, 1)
  assert.equal(call[0].kind, 'contract-call')
  assert.equal(call[0].snapshot.primaryAmount, undefined)

  const native = map(
    [transaction('4', { to: recipient, valueRaw: '10', input: '0x' })],
    [tokenTransfer('4', '0')]
  )
  assert.equal(native.length, 1)
  assert.equal(native[0].kind, 'transfer')
  assert.deepEqual(native[0].snapshot.primaryAmount, { assetId: nativeAssetId, amountRaw: '10' })
})

test('a zero token event does not mask a nonzero event in the same transaction', () => {
  const items = map([transaction('5')], [tokenTransfer('5', '0'), tokenTransfer('5', '4404100000')])
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'contract-call')
  assert.equal(items[0].snapshot.primaryAmount, undefined)
  assert.deepEqual(items[0].segments[0].evidence.assetEffects.changes, [
    { assetId: tokenAssetId, amountRaw: '4404100000', direction: 'outgoing' }
  ])
})

test('correlates ERC-20 credits without treating signer activity as a receipt', () => {
  const creditSender = `0x${'4'.repeat(40)}`
  const transferInput = `0xa9059cbb${address.slice(2).padStart(64, '0')}${'a'.padStart(64, '0')}`
  const credit = tokenTransfer('1', '10', { from: creditSender, to: address, blockHash: undefined })
  const exact = transaction('1', { from: creditSender, input: transferInput })
  const relayed = transaction('1', { from: recipient })
  for (const normal of [exact, relayed]) {
    const [item] = map([normal], [credit])
    assert.equal(item.kind, 'transfer')
    assert.equal(item.completeness, 'complete')
    assert.deepEqual(item.snapshot, {
      schemaVersion: 1,
      direction: 'incoming',
      primaryAmount: { assetId: tokenAssetId, amountRaw: '10' },
      sender: { chainId, address: creditSender },
      recipient: { chainId, address }
    })
    assert.deepEqual(item.segments[0].evidence.assetEffects, {
      source: 'indexer',
      completeness: 'complete',
      changes: [{ assetId: tokenAssetId, amountRaw: '10', direction: 'incoming' }]
    })
  }
  const [walletCall] = map([transaction('1')], [credit])
  assert.equal(walletCall.kind, 'contract-call')
  assert.equal(walletCall.snapshot.direction, 'contract')
  assert.equal(walletCall.segments[0].evidence.assetEffects.completeness, 'partial')

  const [reverted] = map([{ ...exact, failed: true }], [credit])
  assert.equal(reverted.snapshot.direction, 'contract')
  assert.equal(reverted.segments[0].evidence.assetEffects, undefined)
  const [conflicting] = map([exact], [{ ...credit, blockHeight: 101 }])
  assert.equal(conflicting.snapshot.direction, 'contract')
  assert.equal(conflicting.completeness, 'partial')
})

test('retains each receipt beside grouped changes for the originating EVM action', () => {
  const incomingContract = `0x${'4'.repeat(40)}`
  const incomingAssetId = `${chainId}/erc20:${incomingContract}`
  const firstReceipt = tokenTransfer('9', '3', { from: recipient, to: address, logIndex: 1 })
  const items = map(
    [transaction('9', { valueRaw: '7' })],
    [
      tokenTransfer('9', '10'),
      firstReceipt,
      firstReceipt,
      { ...firstReceipt, logIndex: 2 },
      tokenTransfer('9', '5', { assetId: incomingAssetId, from: recipient, to: address })
    ]
  )
  const action = items.find(item => item.kind === 'contract-call')
  const receipts = items.filter(item => item.snapshot.direction === 'incoming')
  assert.equal(items.length, 4)
  assert.equal(new Set(receipts.map(item => item.id)).size, 3)
  assert.deepEqual(receipts.map(item => item.snapshot.primaryAmount.amountRaw).sort(), [
    '3',
    '3',
    '5'
  ])
  assert.equal(action.snapshot.recipient.address, tokenContract)
  assert.deepEqual(action.snapshot.primaryAmount, { assetId: nativeAssetId, amountRaw: '7' })
  assert.deepEqual(action.segments[0].evidence.assetEffects.changes, [
    { assetId: tokenAssetId, amountRaw: '4', direction: 'outgoing' },
    { assetId: incomingAssetId, amountRaw: '5', direction: 'incoming' },
    { assetId: nativeAssetId, amountRaw: '7', direction: 'outgoing' }
  ])
  assert.equal(
    map([transaction('a', { failed: true })], [tokenTransfer('a', '9')])[0].segments[0].evidence
      .assetEffects,
    undefined
  )
  const inconsistent = map(
    [transaction('c')],
    [tokenTransfer('c', '9', { blockHash: hash('d'), blockHeight: 101 })]
  )[0]
  assert.equal(inconsistent.completeness, 'partial')
  assert.equal(inconsistent.segments[0].evidence.assetEffects, undefined)
})

test('token-only grouped effects do not invent a contract recipient', () => {
  const items = map(
    [],
    [tokenTransfer('b', '10'), tokenTransfer('b', '5', { from: recipient, to: address })]
  )
  const action = items.find(item => item.kind === 'contract-call')
  assert.equal(items.length, 2)
  assert.equal(action.snapshot.sender, undefined)
  assert.equal(action.snapshot.recipient, undefined)
  assert.deepEqual(action.segments[0].evidence.assetEffects.changes, [
    { assetId: tokenAssetId, amountRaw: '5', direction: 'outgoing' }
  ])
  const conflicting = map(
    [],
    [
      tokenTransfer('e', '1', { blockHash: undefined }),
      tokenTransfer('e', '2', { blockHash: hash('1') }),
      tokenTransfer('e', '3', { blockHash: hash('2') })
    ]
  )[0]
  assert.equal(conflicting.completeness, 'partial')
  assert.equal(conflicting.segments[0].evidence.assetEffects, undefined)
})

test('cached zero RPC token transfers are removed without affecting other activity', async () => {
  const zero = map([], [tokenTransfer('6', '1')])[0]
  const oldZero = {
    ...zero,
    snapshot: { ...zero.snapshot, primaryAmount: { assetId: tokenAssetId, amountRaw: '0' } }
  }
  const nonzero = map([], [tokenTransfer('7', '1000000')])[0]
  const approveInput = `0x095ea7b3${recipient.slice(2).padStart(64, '0')}${'1'.padStart(64, '0')}`
  const approve = map([transaction('8', { input: approveInput })], [tokenTransfer('8', '0')])[0]
  const localPending = { ...oldZero, id: 'local:pending', source: 'wallet-v2', status: 'broadcast' }
  assert.equal(isZeroValueEvmTokenActivity(oldZero), true)
  assert.equal(isZeroValueEvmTokenActivity(localPending), false)
  assert.equal(isZeroValueEvmTokenActivity(nonzero), false)

  const cache = memoryCache(cacheRecord([oldZero, nonzero, approve]))
  const cachedOnly = createCachedOnlyEvmActivityHistorySource({ chainId, cache: cache.repository })
  const cached = await cachedOnly.readAddressActivity({ scope, address })
  assert.deepEqual(
    cached.map(item => item.id),
    [nonzero.id, approve.id]
  )
  assert.deepEqual(
    cache.record().items.map(item => item.id),
    [nonzero.id, approve.id]
  )

  const fallbackCache = memoryCache({
    ...cacheRecord([oldZero, nonzero, approve]),
    retryAfter: 1_500
  })
  const cachedSource = createCachedEvmActivityHistorySource({
    chainId,
    cache: fallbackCache.repository,
    now: () => 2_000,
    source: {
      readAddressActivity: async () => {
        throw new Error('offline')
      },
      findConfirmedReplacement: async () => null
    }
  })
  assert.deepEqual(
    (await cachedSource.readAddressActivity({ scope, address })).map(item => item.id),
    [nonzero.id, approve.id]
  )

  const batchCache = memoryCache({
    ...cacheRecord([oldZero, nonzero, approve]),
    retryAfter: 1_500
  })
  const batch = createCachedEvmHistoryBatchSource({
    cache: batchCache.repository,
    now: () => 2_000,
    source: {
      readAddressActivities: async () => {
        throw new Error('offline')
      }
    }
  })
  const result = await batch.readAddressActivities([{ chainId, address, scope }])
  assert.deepEqual(
    result.get(chainId).map(item => item.id),
    [nonzero.id, approve.id]
  )
})

function incomingReceipt(digit, amountRaw, overrides = {}) {
  return tokenTransfer(digit, amountRaw, { from: recipient, to: address, ...overrides })
}

test('collapses mixed logIndex and fingerprint receipts for the same incoming transfer', async () => {
  const withLog = map([], [incomingReceipt('d', '22886', { logIndex: 7 })])
  const withoutLog = map([], [incomingReceipt('d', '22886')])
  assert.equal(withLog.length, 1)
  assert.equal(withoutLog.length, 1)
  assert.match(withLog[0].id, /:token-receive:log:7$/)
  assert.match(withoutLog[0].id, /:token-receive:0x3{40}:0x2{40}:22886:0$/)

  const cache = memoryCache(cacheRecord([...withLog, ...withoutLog]))
  const cachedOnly = createCachedOnlyEvmActivityHistorySource({ chainId, cache: cache.repository })
  const cached = await cachedOnly.readAddressActivity({ scope, address })
  assert.deepEqual(
    cached.map(item => item.id),
    [withLog[0].id]
  )
  assert.deepEqual(
    cache.record().items.map(item => item.id),
    [withLog[0].id]
  )

  const refreshCache = memoryCache({
    ...cacheRecord(withLog),
    retryAfter: 1_100
  })
  const reader = createCachedEvmActivityHistorySource({
    chainId,
    cache: refreshCache.repository,
    now: () => 2_000,
    source: {
      readAddressActivity: async () => withoutLog,
      findConfirmedReplacement: async () => null
    }
  })
  assert.deepEqual(
    (await reader.readAddressActivity({ scope, address })).map(item => item.id),
    [withLog[0].id]
  )
  assert.deepEqual(
    refreshCache.record().items.map(item => item.id),
    [withLog[0].id]
  )
})

test('keeps independently identified incoming receipts that share a hash', async () => {
  const first = incomingReceipt('e', '3', { logIndex: 1 })
  const second = incomingReceipt('e', '3', { logIndex: 2 })
  const logged = map([], [first, second])
  assert.equal(logged.length, 2)
  assert.deepEqual(logged.map(item => item.id).sort(), [
    `rpc:evm:${chainId}:${hash('e')}:token-receive:log:1`,
    `rpc:evm:${chainId}:${hash('e')}:token-receive:log:2`
  ])

  const fingerprints = map([], [incomingReceipt('f', '3'), incomingReceipt('f', '3')])
  assert.equal(fingerprints.length, 2)
  assert.equal(new Set(fingerprints.map(item => item.id)).size, 2)

  const cache = memoryCache(cacheRecord([...logged, ...fingerprints]))
  const cachedOnly = createCachedOnlyEvmActivityHistorySource({ chainId, cache: cache.repository })
  const cached = await cachedOnly.readAddressActivity({ scope, address })
  assert.equal(cached.filter(item => item.id.includes(`${hash('e')}:token-receive:`)).length, 2)
  assert.equal(cached.filter(item => item.id.includes(`${hash('f')}:token-receive:`)).length, 2)
})

test('keeps leftover fingerprint receipts when they outnumber log receipts', async () => {
  const logged = map([], [incomingReceipt('g', '3', { logIndex: 1 })])
  const fingerprints = map([], [incomingReceipt('g', '3'), incomingReceipt('g', '3')])
  assert.equal(logged.length, 1)
  assert.equal(fingerprints.length, 2)

  const cache = memoryCache(cacheRecord([...logged, ...fingerprints]))
  const cachedOnly = createCachedOnlyEvmActivityHistorySource({ chainId, cache: cache.repository })
  const cached = await cachedOnly.readAddressActivity({ scope, address })
  const receipts = cached.filter(item => item.id.includes(`${hash('g')}:token-receive:`))
  assert.equal(receipts.length, 2)
  assert.equal(receipts.filter(item => /:token-receive:log:1$/.test(item.id)).length, 1)
  assert.equal(
    receipts.filter(
      item => item.id.includes(':token-receive:') && !/:token-receive:log:\d+$/.test(item.id)
    ).length,
    1
  )

  const reread = await cachedOnly.readAddressActivity({ scope, address })
  assert.deepEqual(reread.map(item => item.id).sort(), cached.map(item => item.id).sort())
})
