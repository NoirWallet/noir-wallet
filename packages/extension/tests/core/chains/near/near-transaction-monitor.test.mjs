import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../../src/core/chains/registry/index.ts'
import {
  createRheaSwapSignedBatchGraph,
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId
} from '../../../../src/core/transactions/domain/index.ts'
import { createNearTransferGraph } from '../../../../src/infrastructure/chains/near/index.ts'
import { NearTransactionMonitor } from '../../../../src/services/chains/near/near-transaction-monitor.ts'
import { InMemoryTransactionRepository } from '../../../../src/infrastructure/persistence/repositories/index.ts'

const chainId = 'near:testnet'
const signerId = '00'.repeat(32)
const scope = { keyDomainId: 'key-domain:near', accountId: 'account:near:0' }
const transactionHash = '11111111111111111111111111111111'
const chains = createInitialProductChainRegistry('testnet')
const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))

async function setup(status) {
  const repository = new InMemoryTransactionRepository()
  const transactionId = `transaction:near:monitor:${status.status}`
  const segmentId = `segment:near:monitor:${status.status}`
  const graph = createNearTransferGraph({
    prepared: {
      chainId,
      accountIndex: 0,
      signerId,
      publicKey: `ed25519:${'1'.repeat(32)}`,
      receiverId: 'alice.testnet',
      depositYocto: '2000000000000000000000000',
      estimatedFeeYocto: '44636512500000000000',
      expectedFeeYocto: '44636512500000000000',
      maximumFeeYocto: '446365125000000000000',
      storageReserveYocto: '1000000000000000000000',
      totalRequiredYocto: '2001446365125000000000000',
      transaction: {
        chainId,
        accountIndex: 0,
        signerId,
        receiverId: 'alice.testnet',
        nonce: '42',
        blockHash: transactionHash,
        actions: [{ type: 'transfer', depositYocto: '2000000000000000000000000' }]
      }
    },
    scope,
    transactionId,
    segmentId,
    assets,
    createdAt: 1_000
  })
  await repository.create(graph)
  await repository.applySegmentEvent({
    scope,
    transactionId,
    segmentId,
    event: {
      id: `event:near:broadcast:${status.status}`,
      status: 'broadcast',
      cause: 'progress',
      observedAt: 1_001,
      evidence: { transactionHash }
    },
    expectedRootRevision: 0,
    expectedSegmentRevision: 0
  })
  let eventId = 0
  const calls = []
  const monitor = new NearTransactionMonitor({
    repository,
    chainId,
    rpc: {
      getTransactionStatus: async (hash, sender) => {
        calls.push([hash, sender])
        return status
      }
    },
    now: () => 2_000,
    createEventId: () => `test-${++eventId}`
  })
  return { repository, transactionId, monitor, calls }
}

test('advances known NEAR transactions to confirming and final', async () => {
  const confirming = await setup({ status: 'confirming' })
  await expect(confirming.monitor.poll([scope])).resolves.toEqual({
    checked: 1,
    applied: 1,
    unchanged: 0,
    errors: 0
  })
  await expect(confirming.repository.get(scope, confirming.transactionId)).resolves.toMatchObject({
    root: { status: 'confirming' },
    segments: [{ status: 'confirming', evidence: { confirmations: 0 } }]
  })
  expect(confirming.calls).toEqual([[transactionHash, signerId]])

  const finalized = await setup({ status: 'final' })
  await finalized.monitor.poll([scope])
  await expect(finalized.repository.get(scope, finalized.transactionId)).resolves.toMatchObject({
    root: { status: 'final' },
    segments: [{ status: 'final', evidence: { confirmations: 1 } }]
  })
})

test('maps NEAR execution failure and leaves unknown transactions unchanged', async () => {
  const failed = await setup({ status: 'failed' })
  await failed.monitor.poll([scope])
  await expect(failed.repository.get(scope, failed.transactionId)).resolves.toMatchObject({
    root: { status: 'failed' },
    segments: [{ status: 'failed', failure: { code: 'reverted' } }]
  })

  const unknown = await setup({ status: 'unknown' })
  await expect(unknown.monitor.poll([scope])).resolves.toEqual({
    checked: 1,
    applied: 0,
    unchanged: 1,
    errors: 0
  })
  await expect(unknown.repository.get(scope, unknown.transactionId)).resolves.toMatchObject({
    root: { status: 'broadcast' }
  })
})

test('finalizes every origin on a multi-step NEAR swap in one poll', async () => {
  const hashes = [
    '11111111111111111111111111111111',
    '11111111111111111111111111111112',
    '11111111111111111111111111111113',
    '11111111111111111111111111111114'
  ]
  const batchScope = { keyDomainId: 'wallet:near', accountId: 'account:near' }
  const repository = new InMemoryTransactionRepository()
  const graph = createRheaSwapSignedBatchGraph({
    transactionId: parseTransactionId('tx:rhea-near:monitor-batch'),
    scope: batchScope,
    binding: {
      schemaVersion: 1,
      provider: 'rhea-cross-chain-dex',
      kind: 'swap',
      quoteHandle: 'rhea-quote:monitor-batch',
      executionId: 'execution-monitor-batch',
      router: 'near-smartx',
      sourceTarget: 'aggregatedex.near',
      sender: 'alice.near',
      originAmountRaw: '1000',
      expiresAt: 5_000,
      isCrossChain: false,
      origin: {
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        protocolChainId: 'near',
        protocolAssetId: 'native'
      },
      destination: {
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/nep141:token.rhealab.near',
        protocolChainId: 'near',
        protocolAssetId: 'nep141:token.rhealab.near',
        recipient: 'alice.near',
        expectedAmountRaw: '900',
        minimumAmountRaw: '850'
      }
    },
    sourceHashes: hashes,
    sourceLabels: [
      'Wrap NEAR',
      'Register token storage',
      'NEAR contract transaction',
      'Swap token deposit'
    ],
    segmentIds: {
      origins: hashes.map((_, index) =>
        parseTransactionSegmentId(`segment:rhea-near:origin:${index}:monitor-batch`)
      ),
      relay: parseTransactionSegmentId('segment:rhea-near:relay:monitor-batch'),
      destination: parseTransactionSegmentId('segment:rhea-near:destination:monitor-batch'),
      refund: parseTransactionSegmentId('segment:rhea-near:refund:monitor-batch')
    },
    now: 1_000
  })
  await repository.create(graph)
  let current = graph
  for (const [index, hash] of hashes.entries()) {
    const origin = current.segments.filter(segment => segment.role === 'origin')[index]
    const result = await repository.applySegmentEvent({
      scope: batchScope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: {
        id: parseTransactionEventId(`event:rhea-near:broadcast:${index}`),
        status: 'broadcast',
        cause: 'progress',
        observedAt: 1_001 + index,
        evidence: { transactionHash: hash, requiredConfirmations: 1 }
      },
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    current = result.graph
  }
  let eventId = 0
  const monitor = new NearTransactionMonitor({
    repository,
    chainId: 'near:mainnet',
    rpc: {
      getTransactionStatus: async () => {
        await Promise.resolve()
        return { status: 'final' }
      }
    },
    now: () => 2_000,
    createEventId: () => `batch-${++eventId}`
  })
  await expect(monitor.poll([batchScope])).resolves.toEqual({
    checked: 4,
    applied: 4,
    unchanged: 0,
    errors: 0
  })
  const finalized = await repository.get(batchScope, graph.root.id)
  expect(
    finalized.segments.filter(segment => segment.role === 'origin').map(segment => segment.status)
  ).toEqual(['final', 'final', 'final', 'final'])
})
