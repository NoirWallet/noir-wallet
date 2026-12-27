import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createEvmHistoryCapabilities,
  createEvmHistoryClient
} from '../../../../src/infrastructure/chains/evm/evm-history-client.ts'
import { createCachedEvmHistoryBatchSource } from '../../../../src/infrastructure/chains/evm/evm-cached-history-source.ts'
import {
  buildActivityReadModel,
  parseActivityReadModel
} from '../../../../src/core/activity/index.ts'

const ADDRESS = `0x${'1'.repeat(40)}`
const OTHER = `0x${'2'.repeat(40)}`
const HASH = `0x${'a'.repeat(64)}`
const BLOCK_HASH = `0x${'b'.repeat(64)}`
const CONTRACT = `0x${'3'.repeat(40)}`
const scope = { keyDomainId: 'keydomain_history-batch', accountId: 'account_history-batch' }
const chains = [
  { chainId: 'eip155:1', nativeAssetId: 'eip155:1/slip44:60' },
  { chainId: 'eip155:8453', nativeAssetId: 'eip155:8453/slip44:60' }
]

function tx(chainId = 'eip155:1', overrides = {}) {
  return {
    chainId,
    transactionHash: HASH,
    blockHash: BLOCK_HASH,
    blockHeight: 100,
    from: OTHER,
    to: ADDRESS,
    valueRaw: '1',
    gasPriceRaw: '2',
    gasUsed: '21000',
    nonce: '1',
    timestamp: 1_700_000_000_000,
    failed: false,
    input: '0x',
    ...overrides
  }
}

function response(result) {
  return new Response(JSON.stringify({ version: 1, ...result }), {
    headers: { 'Content-Type': 'application/json' }
  })
}

function memoryCache(initial = []) {
  const records = new Map(initial.map(value => [value.chainId, value]))
  return {
    repository: {
      read: async chainId => records.get(chainId) ?? null,
      write: async value => {
        records.set(value.chainId, value)
      }
    },
    records
  }
}

test('shares capability reads, replaces routes on refresh and bounds stale fallback', async () => {
  let now = 0
  let chainIds = ['eip155:1']
  const requests = []
  const capabilities = createEvmHistoryCapabilities(
    'https://history.example',
    async (url, init) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', body: init.body })
      return chainIds ? response({ chainIds }) : new Response(null, { status: 503 })
    },
    () => now
  )

  const results = await Promise.all([capabilities(), capabilities()])
  expect(results).toEqual([new Set(chainIds), new Set(chainIds)])
  expect(requests).toEqual([
    { url: 'https://history.example/v1/history/capabilities', method: 'GET', body: undefined }
  ])
  now += 5 * 60_000
  chainIds = ['eip155:8453', 'invalid']
  expect(await capabilities()).toEqual(new Set(['eip155:1']))
  chainIds = ['eip155:8453']
  expect(await capabilities()).toEqual(new Set(['eip155:1']))
  expect(requests).toHaveLength(2)
  now += 60_000
  expect(await capabilities()).toEqual(new Set(chainIds))
  chainIds = null
  now += 60 * 60_000 - 1
  expect(await capabilities()).toEqual(new Set(['eip155:8453']))
  now += 1
  expect(await capabilities()).toEqual(new Set())
})

test('keeps identical transaction hashes on different EVM chains distinct after aggregation', async () => {
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) =>
    JSON.parse(init.body).kind === 'transactions'
      ? response({ items: [tx('eip155:1'), tx('eip155:8453')] })
      : response({ items: [] })
  )
  const result = await client.readAddressActivities(
    chains.map(chain => ({ chainId: chain.chainId, address: ADDRESS, scope }))
  )
  const model = buildActivityReadModel({
    scope,
    localGraphs: [],
    supplementalItems: chains.flatMap(chain => result.get(chain.chainId).items)
  })

  expect(parseActivityReadModel(model).items).toHaveLength(2)
  expect(new Set(model.items.map(item => item.id)).size).toBe(2)
  expect(model.items.map(item => item.segments[0].target.chainId).sort()).toEqual([
    'eip155:1',
    'eip155:8453'
  ])
})

test('batches chains from the earliest block and includes unlisted ERC-20 transfers', async () => {
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    return request.kind === 'transactions'
      ? response({ items: [tx()] })
      : response({
          items: [
            {
              chainId: 'eip155:8453',
              transactionHash: `0x${'c'.repeat(64)}`,
              blockHeight: 101,
              from: OTHER,
              to: ADDRESS,
              contractAddress: CONTRACT,
              decimals: 6,
              timestamp: 1_700_000_000_000,
              amountRaw: '5000000'
            }
          ]
        })
  })

  const result = await client.readAddressActivities([
    { chainId: 'eip155:1', address: ADDRESS, scope, fromBlock: 90 },
    { chainId: 'eip155:8453', address: ADDRESS, scope, fromBlock: 50 }
  ])
  expect(requests).toHaveLength(2)
  for (const kind of ['transactions', 'transfers']) {
    expect(requests.find(request => request.kind === kind)).toEqual({
      kind,
      chainIds: ['eip155:1', 'eip155:8453'],
      address: ADDRESS,
      fromBlock: 50
    })
  }
  for (const [chainId, assetId, amountRaw] of [
    ['eip155:1', chains[0].nativeAssetId, '1'],
    ['eip155:8453', `eip155:8453/erc20:${CONTRACT}`, '5000000']
  ]) {
    expect(result.get(chainId).partial).toBe(false)
    expect(result.get(chainId).items[0]).toMatchObject({
      kind: 'transfer',
      completeness: 'complete',
      snapshot: {
        direction: 'incoming',
        primaryAmount: { assetId, amountRaw },
        sender: { chainId, address: OTHER },
        recipient: { chainId, address: ADDRESS }
      },
      segments: [
        {
          evidence: {
            assetEffects: {
              completeness: 'complete',
              changes: [{ assetId, amountRaw, direction: 'incoming' }]
            }
          }
        }
      ]
    })
  }
})

test('backfills pre-upgrade receipts for contracts outside the old history allowlist', async () => {
  const chainId = 'eip155:56'
  const usdc = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const usdt = '0x55d398326f99059ff775485246999027b3197955'
  const transfers = [
    [usdc, 200, HASH, 'USDC'],
    [usdt, 100, `0x${'d'.repeat(64)}`, 'USDT']
  ].map(([contractAddress, blockHeight, transactionHash, symbol]) => ({
    chainId,
    transactionHash,
    blockHeight,
    from: OTHER,
    to: ADDRESS,
    contractAddress,
    decimals: 18,
    symbol,
    timestamp: 1_700_000_000_000,
    amountRaw: '2000000000000000000'
  }))
  const cache = memoryCache()
  const target = { chainId, scope, address: ADDRESS }
  let now = 1_700_000_001_000
  const reader = (key, indexedTransfers) =>
    createCachedEvmHistoryBatchSource({
      source: createEvmHistoryClient(
        'https://history.example/',
        [
          {
            chainId,
            nativeAssetId: 'eip155:56/slip44:714'
          }
        ],
        async (_url, init) => {
          const { kind, fromBlock } = JSON.parse(init.body)
          return kind === 'transactions'
            ? response({ items: [] })
            : response({
                items: indexedTransfers.filter(transfer => transfer.blockHeight >= (fromBlock ?? 0))
              })
        }
      ),
      cache: cache.repository,
      now: () => now,
      trackedAssetKey: key
    })

  const initial = await reader(`${usdc}:18`, transfers.slice(0, 1)).readAddressActivities([target])
  expect(initial.get(target.chainId)).toHaveLength(1)
  now += 1_000
  const updated = await reader('all-erc20-v1', transfers).readAddressActivities([target])
  const items = buildActivityReadModel({
    scope,
    localGraphs: [],
    supplementalItems: updated.get(target.chainId)
  }).items
  expect(items).toHaveLength(2)
  for (const transfer of transfers) {
    const item = items.find(
      item => item.segments[0].evidence.transactionHash === transfer.transactionHash
    )
    expect(item?.snapshot).toMatchObject({
      direction: 'incoming',
      primaryAmount: {
        assetId: `${target.chainId}/erc20:${transfer.contractAddress}`,
        amountRaw: transfer.amountRaw,
        metadata: { symbol: transfer.symbol, decimals: 18 }
      },
      recipient: { chainId: target.chainId, address: ADDRESS }
    })
  }
})

test('discarding an aborted batch also discards responses from a fetch that ignores abort', async () => {
  let releaseResponses
  const responseGate = new Promise(resolve => {
    releaseResponses = resolve
  })
  const controller = new AbortController()
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    await responseGate
    return JSON.parse(init.body).kind === 'transactions'
      ? response({ items: [tx()] })
      : response({ items: [] })
  })
  const request = client.readAddressActivities(
    chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS })),
    controller.signal
  )
  controller.abort()
  releaseResponses()

  const result = await request
  expect([...result.values()]).toEqual([
    { error: expect.objectContaining({ code: 'cancelled' }) },
    { error: expect.objectContaining({ code: 'cancelled' }) }
  ])
})

test('a batch canceled before dispatch leaves the concurrent caller for the same address active', async () => {
  let releaseResponses
  const responseGate = new Promise(resolve => {
    releaseResponses = resolve
  })
  let requests = 0
  const client = createEvmHistoryClient(
    'https://history.example/',
    [chains[0]],
    async (_url, init) => {
      requests += 1
      await responseGate
      return JSON.parse(init.body).kind === 'transactions'
        ? response({ items: [tx()] })
        : response({ items: [] })
    }
  )
  const cache = memoryCache()
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })
  const firstController = new AbortController()
  const secondController = new AbortController()
  const target = [{ chainId: 'eip155:1', scope, address: ADDRESS }]
  const first = reader.readAddressActivities(target, { signal: firstController.signal })
  const second = reader.readAddressActivities(target, { signal: secondController.signal })
  firstController.abort()
  releaseResponses()

  expect((await first).get('eip155:1')).toEqual([])
  expect((await second).get('eip155:1')).toHaveLength(1)
  expect(requests).toBe(2)
  expect(cache.records.get('eip155:1').successfulSyncAt).toBe(10_000)
})

test('17 due chains refresh in bounded requests and isolate a failed batch', async () => {
  const configured = Array.from({ length: 17 }, (_, index) => {
    const chainId = `eip155:${index + 1}`
    return { chainId, nativeAssetId: `${chainId}/slip44:60` }
  })
  const targets = configured.map(({ chainId }) => ({ chainId, scope, address: ADDRESS }))
  const requests = []
  let failLast = false
  const client = createEvmHistoryClient(
    'https://history.example/',
    configured,
    async (_url, init) => {
      const { chainIds, kind } = JSON.parse(init.body)
      requests.push({ chainIds, kind })
      if (failLast && chainIds.includes('eip155:17')) throw new Error('upstream unavailable')
      return response({
        items: kind === 'transactions' ? chainIds.map(chainId => tx(chainId)) : []
      })
    }
  )
  const cache = memoryCache()
  let now = 10_000
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => now
  })

  await expect(client.readAddressActivities(targets)).rejects.toThrow('Invalid EVM history batch')
  const first = await reader.readAddressActivities(targets)
  for (const kind of ['transactions', 'transfers']) {
    const batches = requests
      .filter(request => request.kind === kind)
      .map(request => request.chainIds)
    expect(batches.map(batch => batch.length)).toEqual([16, 1])
    expect(batches.flat()).toEqual(configured.map(chain => chain.chainId))
  }
  for (const { chainId } of targets) {
    expect(first.get(chainId)).toHaveLength(1)
    expect(cache.records.get(chainId)).toMatchObject({ scope, successfulSyncAt: now })
  }
  expect(await reader.readAddressActivities(targets)).toEqual(first)
  expect(requests).toHaveLength(4)

  now += 6 * 60_000
  failLast = true
  const refreshed = await reader.readAddressActivities(targets)
  expect(refreshed.get('eip155:17')).toEqual(first.get('eip155:17'))
  expect(cache.records.get('eip155:17').successfulSyncAt).toBe(10_000)
  expect(cache.records.get('eip155:1').successfulSyncAt).toBe(now)
  expect(requests).toHaveLength(8)
})

test('an uncached chain omitted by a partial shared page is fetched automatically by chain', async () => {
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    return request.kind === 'transactions'
      ? request.chainIds.length > 1
        ? response({ items: [tx()], nextCursor: 'older' })
        : response({ items: [tx('eip155:8453', { transactionHash: `0x${'c'.repeat(64)}` })] })
      : response({ items: [] })
  })
  const cache = memoryCache()
  let currentTime = 10_000
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => currentTime
  })
  const targets = chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
  const first = await reader.readAddressActivities(targets)
  expect(first.get('eip155:1')).toHaveLength(1)
  expect(first.get('eip155:1')[0].completeness).toBe('partial')
  expect(first.get('eip155:8453')).toHaveLength(1)
  expect(cache.records.get('eip155:8453').successfulSyncAt).toBe(10_000)
  expect(cache.records.get('eip155:1').retryAfter).toBe(40_000)
  expect(requests).toHaveLength(4)
  expect(requests[2].chainIds).toEqual(['eip155:8453'])
  expect(requests[0]).not.toHaveProperty('fromBlock')

  currentTime = 40_000
  const second = await reader.readAddressActivities(targets)
  expect(requests).toHaveLength(6)
  expect(requests[4].chainIds).toEqual(['eip155:1'])
  expect(second.get('eip155:8453')).toHaveLength(1)
})

for (const failedKinds of [['transactions'], ['transactions', 'transfers']]) {
  test(`retries each chain after shared ${failedKinds.join(' and ')} fail`, async () => {
    const requests = []
    const client = createEvmHistoryClient(
      'https://history.example/',
      chains,
      async (_url, init) => {
        const request = JSON.parse(init.body)
        requests.push(request)
        if (request.chainIds.length > 1 && failedKinds.includes(request.kind)) {
          return new Response('', { status: 503 })
        }
        return response({ items: request.kind === 'transactions' ? [tx(request.chainIds[0])] : [] })
      }
    )
    const cache = memoryCache()
    const reader = createCachedEvmHistoryBatchSource({
      source: client,
      cache: cache.repository,
      now: () => 10_000
    })
    const result = await reader.readAddressActivities(
      chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
    )
    expect(requests).toHaveLength(6)
    for (const { chainId } of chains) {
      const retries = requests.filter(
        request => request.chainIds.length === 1 && request.chainIds[0] === chainId
      )
      expect(retries.map(request => request.kind).sort()).toEqual(['transactions', 'transfers'])
      expect(result.get(chainId)).toHaveLength(1)
      expect(cache.records.get(chainId).successfulSyncAt).toBe(10_000)
    }
  })
}

test('a partial single-chain retry does not erase successful shared token history', async () => {
  const tokenHash = `0x${'c'.repeat(64)}`
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    if (request.kind === 'transactions') {
      return request.chainIds.length > 1
        ? new Response('', { status: 503 })
        : response({ items: [tx(request.chainIds[0])] })
    }
    if (request.chainIds.length === 1) return new Response('', { status: 503 })
    return response({
      items: [
        {
          chainId: 'eip155:8453',
          transactionHash: tokenHash,
          blockHeight: 101,
          from: OTHER,
          to: ADDRESS,
          contractAddress: CONTRACT,
          decimals: 6,
          timestamp: 1_700_000_000_000,
          amountRaw: '5000000'
        }
      ]
    })
  })
  const cache = memoryCache()
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })

  const result = await reader.readAddressActivities(
    chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
  )
  expect(result.get('eip155:8453').map(item => item.segments[0].evidence.transactionHash)).toEqual([
    tokenHash
  ])
  expect(cache.records.get('eip155:8453')).toMatchObject({
    successfulSyncAt: 10_000,
    retryAfter: 40_000
  })
})

test('a failed history branch retains failure backoff when single-chain retries also fail', async () => {
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    if (request.kind === 'transfers') throw new Error('upstream unavailable')
    return response({ items: [] })
  })
  const cache = memoryCache()
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })

  const result = await reader.readAddressActivities(
    chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
  )
  expect(requests).toHaveLength(6)
  expect(result.get('eip155:1')).toEqual([])
  expect(result.get('eip155:8453')).toEqual([])
  expect(cache.records.get('eip155:1')).toMatchObject({
    successfulSyncAt: null,
    retryAfter: 70_000
  })
  expect(cache.records.get('eip155:8453')).toMatchObject({
    successfulSyncAt: null,
    retryAfter: 70_000
  })
})

test('a still-truncated single-chain page records failure backoff instead of an empty success', async () => {
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    return request.kind === 'transactions'
      ? response({
          items: request.chainIds.length > 1 ? [tx()] : [],
          nextCursor: 'older'
        })
      : response({ items: [] })
  })
  const cache = memoryCache()
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })

  const result = await reader.readAddressActivities(
    chains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
  )
  expect(requests).toHaveLength(4)
  expect(result.get('eip155:8453')).toEqual([])
  expect(cache.records.get('eip155:8453')).toMatchObject({
    successfulSyncAt: null,
    retryAfter: 70_000,
    items: []
  })
})

test('single-chain retries for omitted chains run at most two at a time', async () => {
  const extraChains = [
    ...chains,
    { chainId: 'eip155:10', nativeAssetId: 'eip155:10/slip44:60' },
    { chainId: 'eip155:137', nativeAssetId: 'eip155:137/slip44:60' }
  ]
  let active = 0
  let peak = 0
  const client = createEvmHistoryClient(
    'https://history.example/',
    extraChains,
    async (_url, init) => {
      const request = JSON.parse(init.body)
      if (request.kind === 'transfers') return response({ items: [] })
      if (request.chainIds.length > 1) {
        return response({ items: [tx()], nextCursor: 'older' })
      }
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setImmediate(resolve))
      active -= 1
      return response({
        items: [
          tx(request.chainIds[0], {
            transactionHash: `0x${request.chainIds[0].charCodeAt(7).toString(16).padStart(2, '0').repeat(32)}`
          })
        ]
      })
    }
  )
  const cache = memoryCache()
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })
  const result = await reader.readAddressActivities(
    extraChains.map(chain => ({ chainId: chain.chainId, scope, address: ADDRESS }))
  )

  expect(peak).toBe(2)
  for (const chain of extraChains) expect(result.get(chain.chainId)).toHaveLength(1)
})

test('locked history polling defers settled reads without delaying receipts after unlock', async () => {
  const cache = memoryCache()
  const minute = 60_000
  let now = 1_000
  let reads = 0
  const reader = createCachedEvmHistoryBatchSource({
    cache: cache.repository,
    now: () => now,
    source: createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
      if (JSON.parse(init.body).kind === 'transfers') return response({ items: [] })
      reads++
      return response({ items: reads === 3 ? [tx()] : [] })
    })
  })
  const targets = [{ chainId: 'eip155:1', address: ADDRESS, scope }]
  await reader.readAddressActivities(targets, { locked: true })
  now += 30 * minute - 1
  await reader.readAddressActivities(targets, { locked: true })
  expect(reads).toBe(1)
  now += 1
  await reader.readAddressActivities(targets, { locked: true })
  expect(reads).toBe(2)
  now += 5 * minute
  await reader.readAddressActivities(targets, { locked: true })
  expect(reads).toBe(2)
  const refreshed = await reader.readAddressActivities(targets)
  expect(refreshed.get('eip155:1')).toHaveLength(1)
})

test('batch cache refreshes pending records after 30 seconds even with a longer stored retry', async () => {
  const cache = memoryCache([
    {
      schemaVersion: 1,
      chainId: 'eip155:1',
      address: ADDRESS,
      scope,
      lastAttemptAt: 1_000,
      successfulSyncAt: 1_000,
      retryAfter: 301_000,
      items: [
        {
          id: 'pending',
          scope,
          source: 'rpc',
          status: 'pending',
          createdAt: 1_000,
          updatedAt: 1_000,
          segments: [{ evidence: { blockHeight: 100 } }]
        }
      ]
    }
  ])
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    return request.kind === 'transactions' ? response({ items: [tx()] }) : response({ items: [] })
  })
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 40_000
  })

  const result = await reader.readAddressActivities([
    { chainId: 'eip155:1', address: ADDRESS, scope }
  ])
  expect(requests).toHaveLength(2)
  expect(requests[0].fromBlock).toBe(88)
  expect(result.get('eip155:1')).toHaveLength(2)
})

test('partial cached history never advances a batch incremental cursor past unseen pages', async () => {
  const cache = memoryCache([
    {
      schemaVersion: 1,
      chainId: 'eip155:1',
      address: ADDRESS,
      scope,
      lastAttemptAt: 1_000,
      successfulSyncAt: 1_000,
      retryAfter: 2_000,
      items: [
        {
          id: 'partial',
          scope,
          source: 'rpc',
          status: 'final',
          completeness: 'partial',
          createdAt: 1_000,
          updatedAt: 1_000,
          segments: [{ evidence: { blockHeight: 100 } }]
        }
      ]
    }
  ])
  const requests = []
  const client = createEvmHistoryClient('https://history.example/', chains, async (_url, init) => {
    const request = JSON.parse(init.body)
    requests.push(request)
    return request.kind === 'transactions' ? response({ items: [tx()] }) : response({ items: [] })
  })
  const reader = createCachedEvmHistoryBatchSource({
    source: client,
    cache: cache.repository,
    now: () => 10_000
  })

  await reader.readAddressActivities([{ chainId: 'eip155:1', address: ADDRESS, scope }])
  expect(requests).toHaveLength(2)
  expect(requests[0]).not.toHaveProperty('fromBlock')
})

for (const [failure, page] of [
  ['a malformed item', { items: [tx(), tx('eip155:8453', { transactionHash: 'bad' })] }],
  ['a reported chain failure', { items: [tx()], failedChainIds: ['eip155:8453'] }]
]) {
  test(`${failure} preserves the affected chain cache and allows another chain to refresh`, async () => {
    const previous = {
      schemaVersion: 1,
      chainId: 'eip155:8453',
      address: ADDRESS,
      scope,
      lastAttemptAt: 1,
      successfulSyncAt: 1,
      retryAfter: 2,
      items: []
    }
    const cache = memoryCache([previous])
    const client = createEvmHistoryClient(
      'https://history.example/',
      chains,
      async (_url, init) => {
        const request = JSON.parse(init.body)
        return request.kind === 'transactions' ? response(page) : response({ items: [] })
      }
    )
    const reader = createCachedEvmHistoryBatchSource({
      source: client,
      cache: cache.repository,
      now: () => 10_000
    })
    const result = await reader.readAddressActivities(
      chains.map(chain => ({ chainId: chain.chainId, address: ADDRESS, scope }))
    )
    expect(result.get('eip155:1')).toHaveLength(1)
    expect(result.get('eip155:8453')).toEqual([])
    expect(cache.records.get('eip155:8453').successfulSyncAt).toBe(1)
    expect(cache.records.get('eip155:8453').retryAfter).toBe(70_000)
  })
}
