import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import { ed25519 } from '@noble/curves/ed25519'
import { utils } from 'near-api-js'
import { testDevice } from '../hardware/test-device.mjs'
import { bindHardwareAdapters } from '../../../src/background/hardware/registry.ts'
import { bindNativeDevice } from '../../../src/background/chains/native/native-signing.ts'
import { NearMultichainSigningClient } from '../../../src/infrastructure/keyring/multichain/near-signing-client.ts'

import { createBatchExecution } from '../../../src/background/swap/rhea/rhea-swap-batch.ts'
import { createRheaSwapClient } from '../../../src/services/swap/rhea/rhea-swap-client.ts'
import { parseTrustedExtensionRuntimeMessage } from '../../../src/lib/runtime-message-security.ts'
import {
  NEAR_MOVE_DEPOSIT_ADDRESS,
  NEAR_MOVE_MEMO
} from '../../../src/core/chains/near/near-incognito-move.ts'
import { parseRheaSwapNearTransactionBatchReview } from '../../../src/services/swap/rhea/rhea-swap-runtime.ts'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes
} from '../../../src/infrastructure/chains/near/near-network-fee.ts'
import { getNearBatchNetworkFee } from '../../../src/services/swap/swap-page-model.ts'
import { publicSendFees } from '../../../src/services/swap/swap-fee-workflow.ts'
import { NearRpcError } from '../../../src/infrastructure/chains/near/near-rpc-client.ts'
import { buildNearTransactionPayload } from '../../../src/infrastructure/keyring/multichain/near-signing-payload.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'
import { assertPersistableTransactionGraph } from '../../../src/infrastructure/persistence/repositories/transaction-repository-support.ts'

const sender = 'alice.near'
const exchangeId = 'near-wrap:stable-exchange'
const exchange = { sender, kind: 'direct-wrap', amountYocto: '1000' }
const sourceHashes = ['1'.repeat(32), `${'1'.repeat(31)}2`]
const fingerprints = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]

function binding(native = false) {
  return {
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    quoteHandle: 'rhea-quote:near-one',
    executionId: 'execution-near-one',
    router: 'near-intents',
    sourceTarget: 'router.near',
    sender,
    originAmountRaw: '1000',
    expiresAt: 5_000,
    isCrossChain: true,
    origin: {
      chainId: 'near:mainnet',
      assetId: native ? 'near:mainnet/slip44:397' : 'near:mainnet/nep141:wrap.near',
      protocolChainId: 'near',
      protocolAssetId: native ? 'native' : 'nep141:wrap.near'
    },
    destination: {
      chainId: 'zcash:mainnet',
      assetId: 'zcash:mainnet/slip44:133',
      protocolChainId: 'zcash',
      protocolAssetId: 'nep141:zec.omft.near',
      recipient: 'u1destination',
      expectedAmountRaw: '900',
      minimumAmountRaw: '850'
    }
  }
}

function plan() {
  return {
    quoteHandle: binding().quoteHandle,
    executionId: binding().executionId,
    chain: 'near',
    tokenIn: 'wrap.near',
    amountIn: '1000',
    transactions: [
      {
        signerId: sender,
        receiverId: 'router.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'swap',
              args: { amount: '1000' },
              gas: '1000000000000',
              deposit: '1'
            }
          }
        ]
      },
      {
        signerId: sender,
        receiverId: 'recipient.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'ft_transfer',
              args: { receiver_id: 'recipient.near', amount: '2' },
              gas: '30000000000000',
              deposit: '1'
            }
          }
        ]
      }
    ]
  }
}

function accountScope() {
  return { keyDomainId: 'wallet:near', accountId: 'account:near' }
}

function activeContext() {
  return {
    accountIndex: 0,
    publicKey: `ed25519:${'1'.repeat(32)}`,
    keyDomainSource: { kind: 'software' },
    chainAccount: {
      id: 'chain-account-near',
      scope: {
        keyDomainId: 'wallet:near',
        accountId: 'account:near',
        chainId: 'near:mainnet'
      },
      identity: { kind: 'account-identifier', value: sender }
    }
  }
}

function implicitKey(accountId) {
  return `ed25519:${utils.serialize.base_encode(Buffer.from(accountId, 'hex'))}`
}

function createStore() {
  const values = new Map()
  return {
    values,
    async get(handle) {
      return values.get(handle) ?? null
    },
    async list() {
      return [...values.values()]
    },
    async put(value) {
      values.set(value.quoteHandle, value)
    },
    async delete(handle) {
      values.delete(handle)
    }
  }
}

function createHarness(overrides = {}) {
  let now = 1_000
  let id = 0
  let preparedIndex = 0
  let confirmedIndex = 0
  const calls = []
  const preparedTransactions = []
  const store = createStore()
  const repository = new InMemoryTransactionRepository()
  const submission = {
    quoteHandle: binding().quoteHandle,
    executionId: binding().executionId,
    router: 'near-intents',
    sourceHash: sourceHashes[1],
    orderId: 'order-near-one',
    statusChainId: 'near',
    reportStatus: 'pending'
  }
  const service = {
    async readNearTransactionBatchPlan() {
      calls.push('read-plan')
      return plan()
    },
    async recordTransactionSubmission(_handle, sourceHash) {
      calls.push(`record:${sourceHash}`)
      return submission
    },
    async reportSubmission() {
      calls.push('report')
      return submission
    },
    async discard() {
      calls.push('discard')
    },
    async readPreparedBuild() {
      return { request: {}, fromChain: 'near', toChain: 'near', raw: {}, execution: {} }
    },
    ...overrides.service
  }
  const signer = {
    async prepare(_keyDomainId, payload) {
      const index = preparedIndex++
      calls.push(`prepare:${index}`)
      preparedTransactions.push(payload.transaction)
      const { signerId } = payload.transaction
      const { summary, payloadBase64 } = await buildNearTransactionPayload(
        payload,
        /^[0-9a-f]{64}$/.test(signerId) ? implicitKey(signerId) : activeContext().publicKey,
        signerId
      )
      return {
        commandId: `command-near-${index}`,
        chainId: 'near:mainnet',
        operation: 'transaction',
        summary,
        payloadFingerprint: {
          algorithm: 'sha256',
          digestHex: fingerprints[index % fingerprints.length]
        },
        execution: overrides.external
          ? { kind: 'external', request: { encoding: 'base64', value: payloadBase64 } }
          : { kind: 'internal' },
        expiresAt: 5_000
      }
    },
    async confirm() {
      const index = confirmedIndex++
      calls.push(`confirm:${index}`)
      return {
        kind: 'signed-payload',
        payload: { encoding: 'base64', value: index === 0 ? 'AQ==' : 'Ag==' },
        transactionId: sourceHashes[index]
      }
    },
    async cancel(_keyDomainId, commandId) {
      calls.push(`cancel:${commandId}`)
    },
    ...overrides.signer
  }
  const rpc = {
    async assertExpectedChain() {
      calls.push('assert-chain')
    },
    async getAccessKey() {
      calls.push('access-key')
      return {
        accountId: sender,
        publicKey: activeContext().publicKey,
        nonce: '40',
        permission: { kind: 'full-access' },
        blockHash: '1'.repeat(32),
        blockHeight: 10
      }
    },
    async getFungibleTokenBalance() {
      calls.push('wrapped-balance')
      return { contractId: 'wrap.near', accountId: sender, amountRaw: '1000' }
    },
    async isFungibleTokenAccountRegistered() {
      calls.push('wrapped-registration')
      return true
    },
    async viewFunction() {
      calls.push('view-function')
      return [true]
    },
    async getAccount(accountId) {
      calls.push('native-balance')
      return {
        accountId,
        amountRaw: '9'.repeat(30),
        lockedRaw: '0',
        storageUsage: 0,
        codeHash: '1'.repeat(32),
        blockHash: '1'.repeat(32),
        blockHeight: 1
      }
    },
    async getGasPrice() {
      calls.push('gas-price')
      return '100000000'
    },
    async getNativeTransferCostConfig() {
      calls.push('protocol-costs')
      return nearCostConfig()
    },
    async broadcastSignedTransactionAndWait(transaction) {
      const index = transaction === 'AQ==' ? 0 : 1
      calls.push(`broadcast:${index}`)
      return {
        transaction: { hash: sourceHashes[index] },
        status: { SuccessValue: '' },
        receipts_outcome: []
      }
    },
    async broadcastSignedTransaction(transaction) {
      const result = await this.broadcastSignedTransactionAndWait(transaction)
      return result.transaction.hash
    },
    async getTransactionStatus() {
      calls.push('status')
      return { status: 'unknown' }
    },
    ...overrides.rpc
  }
  const coordinator = createBatchExecution({
    service,
    signer,
    rpc,
    pending: store,
    directPending: overrides.directPending ?? createStore(),
    ...(overrides.refreshChainBalances
      ? { refreshChainBalances: overrides.refreshChainBalances }
      : {}),
    repository,
    loadContext:
      overrides.loadContext ??
      (async () => ({
        ...activeContext(),
        ...(overrides.external
          ? { keyDomainSource: { kind: 'hardware', vendor: 'ledger', capabilities: ['near'] } }
          : {})
      })),
    ...(overrides.deriveNearPea ? { deriveNearPea: overrides.deriveNearPea } : {}),
    scheduleMonitoring: async () => calls.push('schedule'),
    delay: async () => {},
    now: () => now,
    createId: () => `stable-near-${++id}`
  })
  return {
    coordinator,
    client: createRheaSwapClient(async request => {
      const message = parseTrustedExtensionRuntimeMessage(request)
      if (message.type === 'PREPARE_RHEA_SWAP_EXECUTION') {
        const result = message.exchange
          ? {
              kind: 'exchange',
              review: await coordinator.direct.prepare(exchangeId, message.exchange)
            }
          : {
              kind: 'batch',
              review: await coordinator.prepare(
                message.quoteHandle,
                message.binding,
                message.executionMode
              )
            }
        return { result }
      }
      const execution = message.exchangeId ? coordinator.direct : coordinator
      const handle = message.exchangeId ?? message.quoteHandle
      if (message.type === 'CONFIRM_RHEA_SWAP_EXECUTION') {
        return { result: await execution.confirm(handle, message.payloadFingerprint) }
      }
      if (message.type === 'CANCEL_RHEA_SWAP_EXECUTION') {
        await execution.cancel(handle)
        return { success: true }
      }
      throw new Error('Unexpected swap request')
    }),
    calls,
    preparedTransactions,
    repository,
    store,
    setNow(value) {
      now = value
    }
  }
}

test('signs and broadcasts every NEAR transaction before reporting the final hash', async () => {
  const harness = createHarness()
  const { kind, review } = await harness.client.prepareExecution(binding(), 'main')

  expect(kind).toBe('batch')
  expect(review.summaries).toHaveLength(2)
  const result = await harness.client.confirmExecution(
    binding().quoteHandle,
    review.payloadFingerprint
  )
  expect(result.submission.sourceHash).toBe(sourceHashes[1])
  expect(result.graph.root.status).toBe('confirming')
  expect(
    result.graph.segments
      .filter(segment => segment.role === 'origin')
      .map(segment => segment.status)
  ).toEqual(['confirming', 'confirming'])
  expect(
    result.graph.segments
      .filter(segment => segment.role === 'origin')
      .map(segment => segment.evidence.transactionHash)
  ).toEqual(sourceHashes)
  expect(harness.calls).toContain(`record:${sourceHashes[1]}`)
  expect(harness.calls.indexOf('broadcast:1')).toBeLessThan(
    harness.calls.indexOf(`record:${sourceHashes[1]}`)
  )
  expect(() => assertPersistableTransactionGraph(result.graph)).not.toThrow()
  expect(harness.store.values.size).toBe(0)
})

test('recovers the funded NEAR batch after its pending session has been cleared', async () => {
  const { GasStationFundingCoordinator } =
    await import('@/background/gas-station/gas-station-funding-coordinator')
  const { createGasStationFundingActivity } =
    await import('@/background/gas-station/gas-station-funding-activity')
  const { GAS_STATION_FUNDING_TASKS_KEY } =
    await import('@/background/gas-station/gas-station-funding-task')
  const harness = createHarness()
  const quote = binding()
  const scope = { ...accountScope(), network: 'mainnet' }
  const task = {
    ...scope,
    id: 'batch',
    idempotencyKey: 'batch',
    unlockEpoch: 'epoch',
    chainId: quote.origin.chainId,
    chain: 'near',
    transactionId: 'transaction:evm:batch',
    segmentId: 'segment:evm:batch',
    recipient: sender,
    amount: '20',
    intentKey: quote.quoteHandle,
    createdAt: 1000,
    updatedAt: 1000,
    expiresAt: quote.expiresAt,
    status: 'submitting',
    gasStatus: 'SETTLED',
    gasRequestId: 'gas',
    activity: {
      kind: 'swap',
      senderAddress: sender,
      recipientAddress: quote.destination.recipient,
      recipientChainId: quote.destination.chainId,
      assetId: quote.origin.assetId,
      amountRaw: quote.originAmountRaw,
      feeAssetId: 'near:mainnet/slip44:397',
      feeLimitRaw: '20'
    },
    continuation: {
      kind: 'swap',
      quoteHandle: quote.quoteHandle,
      binding: quote,
      sourceChainId: quote.origin.chainId
    }
  }
  const review = await harness.coordinator.prepare(quote.quoteHandle, quote)
  const result = await harness.coordinator.confirm(quote.quoteHandle, review.payloadFingerprint)
  expect(harness.store.values.size).toBe(0)
  await createGasStationFundingActivity(harness.repository, task, quote.expiresAt + 1)
  const records = { [GAS_STATION_FUNDING_TASKS_KEY]: [task] }
  const restored = new GasStationFundingCoordinator({
    network: scope.network,
    repository: harness.repository,
    storage: { get: async () => records, set: async items => Object.assign(records, items) },
    readActiveScope: async () => scope,
    isUnlocked: async () => true,
    continueTask: async () => {
      throw new Error('A submitted batch must not start again')
    }
  })
  await restored.resume()
  expect(await restored.get(task.id)).toMatchObject({
    status: 'completed',
    result: { kind: 'swap', transactionId: result.graph.root.id, status: 'broadcast' }
  })
})

test('recovers a partially broadcast signed batch without signing again after expiry', async () => {
  let allowSecondBroadcast = false
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 1 && !allowSecondBroadcast) throw new Error('response unavailable')
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const pendingResult = await harness.coordinator.confirm(
    binding().quoteHandle,
    review.payloadFingerprint
  )
  expect(pendingResult.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'signed', evidence: { transactionHash: sourceHashes[1] } }
  ])

  const [pending] = await harness.store.list()
  expect(pending.signedTransactions).toHaveLength(2)
  const graph = await harness.repository.get(pending.scope, `tx:rhea-near:${pending.graphSuffix}`)
  expect(graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'signed', evidence: { transactionHash: sourceHashes[1] } }
  ])
  expect(() => assertPersistableTransactionGraph(graph)).not.toThrow()

  allowSecondBroadcast = true
  harness.setNow(6_000)
  await expect(harness.coordinator.recoverSigned()).resolves.toBe(1)
  expect(harness.calls.filter(call => call.startsWith('confirm:'))).toHaveLength(2)
  expect(harness.calls.filter(call => call === 'read-plan')).toHaveLength(2)
  expect(harness.calls.filter(call => call === 'broadcast:0')).toHaveLength(1)
  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([
    'broadcast:0',
    'broadcast:1',
    'broadcast:1'
  ])
  expect(harness.calls.indexOf('broadcast:1')).toBeLessThan(
    harness.calls.lastIndexOf(`record:${sourceHashes[1]}`)
  )
})

test('stops before the next broadcast if the active account changed after the first commit', async () => {
  const context = activeContext()
  const broadcasts = []
  const harness = createHarness({
    loadContext: async () => context,
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        broadcasts.push(transaction)
        context.chainAccount.scope.accountId = 'account:other'
        return {
          transaction: { hash: sourceHashes[0] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(review.quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/active Account changed/)
  expect(broadcasts).toEqual(['AQ=='])
  expect(await harness.coordinator.hasSignedPending(review.quoteHandle)).toBe(true)
})

test('does not report a NEAR swap when a commit has no execution result', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        return { transaction: { hash: sourceHashes[index] }, status: {} }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/did not execute/)

  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual(['broadcast:0'])
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(0)
  expect(harness.store.values.size).toBe(0)
  const graph = await harness.repository.get(accountScope(), 'tx:rhea-near:stable-near-1')
  expect(graph.root.status).toBe('failed')
  expect(graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'failed', failure: { code: 'invalid' } },
    { status: 'signed' }
  ])
})

test('stops the batch when a committed NEAR transaction has a failed receipt', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 0) {
          return {
            transaction: { hash: sourceHashes[index] },
            status: { SuccessValue: '' },
            receipts_outcome: []
          }
        }
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: 'IjAi' },
          receipts_outcome: [
            {
              id: sourceHashes[index],
              outcome: {
                status: {
                  Failure: {
                    ActionError: {
                      kind: {
                        FunctionCallError: { ExecutionError: 'Smart contract panicked: slippage' }
                      }
                    }
                  }
                }
              }
            }
          ]
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/failed on chain/)

  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([
    'broadcast:0',
    'broadcast:1'
  ])
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(0)
  expect(harness.store.values.size).toBe(0)
  const graph = await harness.repository.get(accountScope(), 'tx:rhea-near:stable-near-1')
  expect(graph.root.status).toBe('failed')
  expect(graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    {
      status: 'failed',
      failure: { code: 'reverted' },
      evidence: { transactionHash: sourceHashes[1] }
    }
  ])
})

test('stops the batch when a committed NEAR transaction fails', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 0) {
          return {
            transaction: { hash: sourceHashes[index] },
            status: { SuccessValue: '' },
            receipts_outcome: []
          }
        }
        return {
          transaction: { hash: sourceHashes[index] },
          status: {
            Failure: {
              ActionError: {
                kind: { FunctionCallError: { ExecutionError: 'Smart contract panicked' } }
              }
            }
          }
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/Smart contract panicked/)

  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([
    'broadcast:0',
    'broadcast:1'
  ])
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(0)
  expect(harness.store.values.size).toBe(0)
  const graph = await harness.repository.get(accountScope(), 'tx:rhea-near:stable-near-1')
  expect(graph.root.status).toBe('failed')
  expect(graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    {
      status: 'failed',
      failure: { code: 'reverted' },
      evidence: { transactionHash: sourceHashes[1] }
    }
  ])
})

test('stops the batch when NEAR rejects the first signed transaction', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait() {
        harness.calls.push('broadcast:0')
        throw new NearRpcError('rpc-error', 'NEAR RPC request failed')
      },
      async getTransactionStatus() {
        harness.calls.push('status')
        return { status: 'unknown' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow('NEAR RPC request failed')

  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual(['broadcast:0'])
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(0)
  expect(harness.store.values.size).toBe(0)
  const graph = await harness.repository.get(accountScope(), 'tx:rhea-near:stable-near-1')
  expect(graph.segments.filter(segment => segment.role === 'origin')[0]).toMatchObject({
    status: 'failed',
    failure: { code: 'invalid' },
    evidence: { transactionHash: sourceHashes[0] }
  })
})

test('records an executed NEAR swap when the commit request times out', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 1) throw new NearRpcError('timeout', 'NEAR RPC request timed out')
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      },
      async getTransactionStatus() {
        return { status: 'executed' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const result = await harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)

  expect(result.submission.sourceHash).toBe(sourceHashes[1])
  expect(harness.calls).toContain(`record:${sourceHashes[1]}`)
  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'confirming', evidence: { transactionHash: sourceHashes[1] } }
  ])
  expect(harness.store.values.size).toBe(0)
})

test('records a confirming NEAR swap when the commit request times out', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 1) throw new NearRpcError('timeout', 'NEAR RPC request timed out')
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      },
      async getTransactionStatus() {
        harness.calls.push('status')
        return { status: 'confirming' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const result = await harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)

  expect(result.submission.sourceHash).toBe(sourceHashes[1])
  expect(harness.calls).toContain(`record:${sourceHashes[1]}`)
  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'confirming', evidence: { transactionHash: sourceHashes[1] } }
  ])
  expect(harness.store.values.size).toBe(0)
})

test('returns the signed NEAR graph when the chain has not observed the broadcast', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 1) throw new NearRpcError('timeout', 'NEAR RPC request timed out')
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      },
      async getTransactionStatus() {
        harness.calls.push('status')
        return { status: 'unknown' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const result = await harness.client.confirmExecution(
    binding().quoteHandle,
    review.payloadFingerprint
  )

  expect(result.graph.root.id).toBe(`tx:rhea-near:${(await harness.store.list())[0].graphSuffix}`)
  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'signed', evidence: { transactionHash: sourceHashes[1] } }
  ])
  expect(harness.store.values.size).toBe(1)
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(1)
})

test('records an executed NEAR swap when a later broadcast is rejected', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        if (index === 1) throw new NearRpcError('rpc-error', 'NEAR RPC request failed')
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      },
      async getTransactionStatus() {
        return { status: 'executed' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const result = await harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)

  expect(result.submission.sourceHash).toBe(sourceHashes[1])
  expect(harness.calls).toContain(`record:${sourceHashes[1]}`)
  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'confirming', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'confirming', evidence: { transactionHash: sourceHashes[1] } }
  ])
  expect(harness.store.values.size).toBe(0)
})

test('records a finalized NEAR swap origin when commit returns FINAL', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const index = transaction === 'AQ==' ? 0 : 1
        harness.calls.push(`broadcast:${index}`)
        return {
          transaction: { hash: sourceHashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: [],
          final_execution_status: 'FINAL'
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const result = await harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  expect(result.graph.root.status).toBe('confirming')
  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toMatchObject([
    { status: 'final', evidence: { transactionHash: sourceHashes[0] } },
    { status: 'final', evidence: { transactionHash: sourceHashes[1] } }
  ])
})

test('cancels every unsigned NEAR command', async () => {
  const harness = createHarness()
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  await harness.client.cancelExecution(binding().quoteHandle)

  expect(harness.calls).toContain('cancel:command-near-0')
  expect(harness.calls).toContain('cancel:command-near-1')
  expect(harness.store.values.size).toBe(0)
})

test('invalidating an unsigned review discards the quote', async () => {
  const liveQuotes = new Set([binding().quoteHandle])
  const harness = createHarness({
    service: {
      async discard(handle) {
        liveQuotes.delete(handle)
        harness.calls.push('discard')
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  await harness.coordinator.invalidate(() => true)

  expect(harness.store.values.size).toBe(0)
  expect(liveQuotes.has(binding().quoteHandle)).toBe(false)
})

test('keeps the quote after cancelling an unsigned review so signing can be prepared again', async () => {
  const liveQuotes = new Set([binding().quoteHandle])
  const harness = createHarness({
    service: {
      async discard(handle) {
        liveQuotes.delete(handle)
        harness.calls.push('discard')
      },
      async readQuoteSecurityContext(handle) {
        if (!liveQuotes.has(handle)) throw new Error('RHEA Swap quote session was not found')
        return { request: { fromChain: 'near' }, scope: null }
      },
      async readNearTransactionBatchPlan(handle) {
        if (!liveQuotes.has(handle)) throw new Error('RHEA Swap quote session was not found')
        return plan()
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  await harness.client.cancelExecution(binding().quoteHandle)

  expect(harness.store.values.size).toBe(0)
  await expect(
    harness.coordinator.prepare(binding().quoteHandle, binding())
  ).resolves.toMatchObject({
    quoteHandle: binding().quoteHandle
  })
})

test('rejects a changed later command fingerprint before requesting the first signature', async () => {
  const harness = createHarness({ external: true })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const pending = await harness.store.get(review.quoteHandle)
  await harness.store.put({
    ...pending,
    commands: [pending.commands[0], { ...pending.commands[1], payloadFingerprint: fingerprints[2] }]
  })
  await expect(
    harness.coordinator.confirm(review.quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/commands changed/)
  expect(harness.calls).not.toContain('confirm:0')
})

test('binds a NEAR batch to a registered device and broadcasts each verified transaction once', async t => {
  const secret = new Uint8Array(32).fill(7)
  const publicKey = `ed25519:${utils.serialize.base_encode(ed25519.getPublicKey(secret))}`
  const source = { kind: 'hardware', ...testDevice }
  const scope = accountScope()
  const signatures = []
  const broadcasts = []
  const resolve = bindHardwareAdapters({
    [testDevice.vendor]: {
      near: {
        resolveAccount: async () => ({
          accountId: scope.accountId,
          publicKey,
          address: sender,
          path: "m/44'/397'/0'/0'/1'"
        }),
        async requestSignature(request, binding) {
          await binding.validate()
          const payload = Buffer.from(request.payloadBase64, 'base64')
          const digest = createHash('sha256').update(payload).digest()
          signatures.push(utils.serialize.base_encode(digest))
          return {
            kind: request.kind,
            publicKey,
            signatureBase64: Buffer.from(ed25519.sign(digest, secret)).toString('base64')
          }
        }
      }
    }
  })
  const device = bindNativeDevice(
    'near',
    vendor => resolve(vendor)?.near,
    async () => ({
      manifest: { activeAccount: scope },
      keyDomains: [{ id: scope.keyDomainId, source }]
    })
  )
  const client = new NearMultichainSigningClient({
    device,
    now: () => 1000,
    credentials: {
      getCredentialBinding: async () => {
        throw new Error('Unexpected software signing')
      }
    }
  })
  t.after(() => client.destroy())
  const harness = createHarness({
    loadContext: async () => ({ ...activeContext(), publicKey, keyDomainSource: source }),
    signer: {
      prepare: client.prepare.bind(client),
      confirm: client.confirm.bind(client),
      cancel: client.cancel.bind(client)
    },
    rpc: {
      async broadcastSignedTransactionAndWait(transaction) {
        const payload = Buffer.from(transaction, 'base64').subarray(0, -65)
        const hash = utils.serialize.base_encode(createHash('sha256').update(payload).digest())
        broadcasts.push(hash)
        return { transaction: { hash }, status: { SuccessValue: '' }, receipts_outcome: [] }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const confirm = () => harness.coordinator.confirm(review.quoteHandle, review.payloadFingerprint)
  const [first, second] = await Promise.all([confirm(), confirm()])
  expect(second.graph.root.id).toBe(first.graph.root.id)
  expect(new Set(signatures).size).toBe(2)
  expect(signatures).toHaveLength(2)
  expect(broadcasts).toEqual(signatures)
})

test('keeps partial signing progress without asking the device to sign during recovery', async () => {
  const commands = []
  const harness = createHarness({
    external: true,
    signer: {
      async confirm(_scope, commandId) {
        commands.push(commandId)
        if (commands.length === 2) throw new Error('Device disconnected')
        const index = Number(commandId.at(-1))
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: index === 0 ? 'AQ==' : 'Ag==' },
          transactionId: sourceHashes[index]
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  const { quoteHandle, payloadFingerprint } = review
  await expect(harness.coordinator.confirm(quoteHandle, payloadFingerprint)).rejects.toThrow(
    /disconnected/
  )
  await harness.coordinator.cancel(quoteHandle)
  expect(await harness.coordinator.hasSignedPending(quoteHandle)).toBe(true)
  expect(await harness.coordinator.recoverSigned()).toBe(0)
  expect(commands).toEqual(['command-near-0', 'command-near-1'])
  expect(harness.calls).not.toContain('broadcast:0')
  await expect(harness.coordinator.confirm(quoteHandle, payloadFingerprint)).resolves.toMatchObject(
    { graph: { root: { status: 'confirming' } } }
  )
  expect(commands).toEqual(['command-near-0', 'command-near-1', 'command-near-1'])
})

test('External NEAR review binds the batch and shares concurrent confirmation', async () => {
  let changed = false
  let releaseSigning
  const signingGate = new Promise(resolve => {
    releaseSigning = resolve
  })
  const harness = createHarness({
    external: true,
    service: {
      async readNearTransactionBatchPlan() {
        harness.calls.push('read-plan')
        const current = plan()
        if (changed) current.transactions[1].actions[0].params.deposit = '3'
        return current
      }
    },
    signer: {
      async confirm(_keyDomainId, commandId) {
        const index = Number(commandId.at(-1))
        harness.calls.push(`confirm:${index}`)
        await signingGate
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: index === 0 ? 'AQ==' : 'Ag==' },
          transactionId: sourceHashes[index]
        }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  changed = true
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/changed after review/)
  expect(harness.calls).not.toContain('confirm:0')

  changed = false
  const first = harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  const joined = harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  expect(joined).toBe(first)
  await expect(harness.coordinator.confirm(binding().quoteHandle, 'a'.repeat(64))).rejects.toThrow(
    /unavailable or expired/
  )
  releaseSigning()
  await expect(first).resolves.toMatchObject({ graph: { root: { status: 'confirming' } } })
  await expect(joined).resolves.toMatchObject({ graph: { root: { status: 'confirming' } } })
  expect(harness.calls.filter(call => call.startsWith('confirm:'))).toHaveLength(2)
})

test('NEAR batch review expiry follows the quote and refreshes each Ledger step', async () => {
  const refreshes = []
  let preparedIndex = 0
  const harness = createHarness({
    external: true,
    signer: {
      async prepare(_keyDomainId, payload) {
        const index = preparedIndex++
        const { signerId } = payload.transaction
        const { summary, payloadBase64 } = await buildNearTransactionPayload(
          payload,
          /^[0-9a-f]{64}$/.test(signerId) ? implicitKey(signerId) : activeContext().publicKey,
          signerId
        )
        return {
          commandId: `command-near-${index}`,
          chainId: 'near:mainnet',
          operation: 'transaction',
          summary,
          payloadFingerprint: {
            algorithm: 'sha256',
            digestHex: fingerprints[index % fingerprints.length]
          },
          execution: { kind: 'external', request: { encoding: 'base64', value: payloadBase64 } },
          expiresAt: 2_000
        }
      },
      refreshExpiry(_keyDomainId, commandId, deadlineAt) {
        refreshes.push({ commandId, deadlineAt })
        return Math.min(4_000, deadlineAt ?? 4_000)
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(review.expiresAt).toBe(binding().expiresAt)
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).resolves.toMatchObject({ graph: { root: { status: 'confirming' } } })
  expect(refreshes).toEqual([
    { commandId: 'command-near-0', deadlineAt: binding().expiresAt },
    { commandId: 'command-near-1', deadlineAt: binding().expiresAt }
  ])
})

test('NEAR device signing confirms a persisted transaction-only fingerprint and the prior expanded fingerprint', async () => {
  for (const expanded of [false, true]) {
    const harness = createHarness({ external: true })
    const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
    const [pending] = await harness.store.list()
    const fingerprintInput = expanded
      ? { tokenIn: plan().tokenIn, amountIn: plan().amountIn, transactions: plan().transactions }
      : plan().transactions
    const expected = createHash('sha256')
      .update(JSON.stringify([JSON.stringify(fingerprintInput)]))
      .digest('hex')
    if (!expanded) expect(pending.planFingerprint).toBe(expected)
    if (expanded) await harness.store.put({ ...pending, planFingerprint: expected })
    await expect(
      harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
    ).resolves.toMatchObject({ graph: { root: { status: 'confirming' } } })
  }
})

test('native NEAR prepends the wrapped shortfall and registration deposit before signer review', async () => {
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '400' }
      },
      async isFungibleTokenAccountRegistered() {
        return false
      }
    }
  })
  const review = await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))

  expect(review.summaries).toHaveLength(3)
  expect(harness.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'wrap.near',
    'router.near',
    'recipient.near'
  ])
  expect(harness.preparedTransactions[0].actions).toEqual([
    {
      type: 'functionCall',
      methodName: 'near_deposit',
      args: 'e30=',
      gas: '50000000000000',
      depositYocto: '1250000000000000001000'
    }
  ])
  expect(harness.preparedTransactions.map(transaction => transaction.nonce)).toEqual([
    '41',
    '42',
    '43'
  ])
})

test('explicit wrap.near input does not prepend near_deposit', async () => {
  let balanceReads = 0
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        balanceReads += 1
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '400' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(review.summaries).toHaveLength(2)
  expect(harness.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'router.near',
    'recipient.near'
  ])
  expect(
    harness.preparedTransactions.some(transaction =>
      transaction.actions.some(action => action.methodName === 'near_deposit')
    )
  ).toBe(false)
  expect(balanceReads).toBe(1)
  expect(harness.preparedTransactions[1].actions[0]).toMatchObject({
    methodName: 'ft_transfer',
    depositYocto: '1'
  })
})

test('wNEAR drops native funding and keeps the fungible transfer at one yocto', async () => {
  const funded = plan()
  funded.transactions = [
    {
      signerId: sender,
      receiverId: 'wrap.near',
      actions: [
        {
          type: 'FunctionCall',
          params: {
            methodName: 'storage_deposit',
            args: { account_id: 'intents.near', registration_only: true },
            gas: '50000000000000',
            deposit: '1250000000000000000000'
          }
        },
        {
          type: 'FunctionCall',
          params: {
            methodName: 'near_deposit',
            args: {},
            gas: '50000000000000',
            deposit: '1129706865694300000000000'
          }
        },
        {
          type: 'FunctionCall',
          params: {
            methodName: 'ft_transfer',
            args: { receiver_id: 'intents.near', amount: '1000' },
            gas: '30000000000000',
            deposit: '1129706865694300000000001'
          }
        }
      ]
    },
    {
      signerId: sender,
      receiverId: 'someone.near',
      actions: [{ type: 'Transfer', params: { deposit: '1129706865694300000000000' } }]
    }
  ]
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return funded
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(harness.preparedTransactions).toHaveLength(1)
  expect(harness.preparedTransactions[0].receiverId).toBe('wrap.near')
  expect(harness.preparedTransactions[0].actions.map(action => action.methodName)).toEqual([
    'ft_transfer'
  ])
  expect(harness.preparedTransactions[0].actions[0].depositYocto).toBe('1')
  expect(harness.calls).not.toContain('broadcast:0')
})

function aggregatorSwapPlan() {
  return {
    quoteHandle: binding().quoteHandle,
    executionId: binding().executionId,
    chain: 'near',
    tokenIn: 'wrap.near',
    amountIn: '1000',
    transactions: [
      {
        signerId: sender,
        receiverId: 'token.rhealab.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'storage_deposit',
              args: { account_id: sender, registration_only: true },
              gas: '50000000000000',
              deposit: '1250000000000000000000'
            }
          }
        ]
      },
      {
        signerId: sender,
        receiverId: 'wrap.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'storage_deposit',
              args: { account_id: 'aggregatedex.near', registration_only: true },
              gas: '50000000000000',
              deposit: '1250000000000000000000'
            }
          }
        ]
      },
      {
        signerId: sender,
        receiverId: 'aggregatedex.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'tokens_storage_deposit',
              args: { tokens: ['token.rhealab.near'], user: sender },
              gas: '30000000000000',
              deposit: '5000000000000000000000'
            }
          }
        ]
      },
      {
        signerId: sender,
        receiverId: 'wrap.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'ft_transfer_call',
              args: { amount: '1000', receiver_id: 'aggregatedex.near', msg: '{}' },
              gas: '300000000000000',
              deposit: '1'
            }
          }
        ]
      }
    ]
  }
}

test('NEAR swap skips storage registration that is already complete', async () => {
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return aggregatorSwapPlan()
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(harness.preparedTransactions).toHaveLength(1)
  expect(harness.preparedTransactions[0].receiverId).toBe('wrap.near')
  expect(harness.preparedTransactions[0].actions.map(action => action.methodName)).toEqual([
    'ft_transfer_call'
  ])
  expect(review.attachedDepositsYocto).toBe('1')
})

test('NEAR swap keeps storage registration when the account is not registered', async () => {
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return aggregatorSwapPlan()
      }
    },
    rpc: {
      async isFungibleTokenAccountRegistered() {
        return false
      },
      async viewFunction() {
        return [false]
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(harness.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'token.rhealab.near',
    'wrap.near',
    'aggregatedex.near',
    'wrap.near'
  ])
  expect(
    harness.preparedTransactions.map(transaction =>
      transaction.actions.map(action => action.methodName)
    )
  ).toEqual([
    ['storage_deposit'],
    ['storage_deposit'],
    ['tokens_storage_deposit'],
    ['ft_transfer_call']
  ])
})

test('NEAR swap keeps storage registration when the registration query fails', async () => {
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return aggregatorSwapPlan()
      }
    },
    rpc: {
      async isFungibleTokenAccountRegistered() {
        throw new Error('NEAR RPC request failed')
      },
      async viewFunction() {
        throw new Error('NEAR RPC request failed')
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(harness.preparedTransactions).toHaveLength(4)
  expect(harness.preparedTransactions[0].actions[0].methodName).toBe('storage_deposit')
  expect(harness.preparedTransactions[2].actions[0].methodName).toBe('tokens_storage_deposit')
})

test('NEAR swap drops only the completed storage action from a mixed transaction', async () => {
  const mixed = aggregatorSwapPlan()
  mixed.transactions = [
    {
      signerId: sender,
      receiverId: 'wrap.near',
      actions: [
        {
          type: 'FunctionCall',
          params: {
            methodName: 'storage_deposit',
            args: { account_id: 'intents.near', registration_only: true },
            gas: '50000000000000',
            deposit: '1250000000000000000000'
          }
        },
        {
          type: 'FunctionCall',
          params: {
            methodName: 'ft_transfer_call',
            args: { amount: '1000', receiver_id: 'aggregatedex.near', msg: '{}' },
            gas: '300000000000000',
            deposit: '1'
          }
        }
      ]
    }
  ]
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return mixed
      }
    }
  })
  await harness.coordinator.prepare(binding().quoteHandle, binding())
  expect(harness.preparedTransactions).toHaveLength(1)
  expect(harness.preparedTransactions[0].actions.map(action => action.methodName)).toEqual([
    'ft_transfer_call'
  ])
})

test('native NEAR hold ignores quote storage that is already registered', async () => {
  const nativePlan = aggregatorSwapPlan()
  nativePlan.tokenIn = 'native'
  const registered = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return nativePlan
      },
      async readQuoteSecurityContext() {
        return { request: { sender } }
      }
    },
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      }
    }
  })
  const withoutStorage = aggregatorSwapPlan()
  withoutStorage.tokenIn = 'native'
  withoutStorage.transactions = [withoutStorage.transactions[3]]
  const baseline = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return withoutStorage
      },
      async readQuoteSecurityContext() {
        return { request: { sender } }
      }
    },
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      }
    }
  })
  const nativeBinding = binding(true)
  await expect(
    registered.coordinator.readNearDirectNativeHold(nativeBinding.quoteHandle, sender)
  ).resolves.toBe(
    await baseline.coordinator.readNearDirectNativeHold(nativeBinding.quoteHandle, sender)
  )
})

test('wNEAR fails before signing when the fungible balance cannot cover the transfer', async () => {
  const funded = plan()
  funded.transactions[1].actions[0].params.deposit = '5000'
  funded.transactions[1].actions[0].params.args.amount = '1001'
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        harness.calls.push('wrapped-balance')
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '1000' }
      }
    },
    service: {
      async readNearTransactionBatchPlan() {
        return funded
      }
    }
  })
  await expect(harness.coordinator.prepare(binding().quoteHandle, binding())).rejects.toThrow(
    'wNEAR balance is insufficient'
  )
  expect(harness.calls).not.toContain('prepare:0')
  expect(harness.calls).not.toContain('broadcast:0')
})

test('reports the NEAR balance rejection and does not submit the swap', async () => {
  const harness = createHarness({
    rpc: {
      async broadcastSignedTransactionAndWait() {
        harness.calls.push('broadcast:0')
        throw new NearRpcError(
          'rpc-error',
          'Not enough NEAR. Available 0.110042 NEAR. Required 1.129707 NEAR.'
        )
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow('Not enough NEAR. Available 0.110042 NEAR. Required 1.129707 NEAR.')
  expect(harness.calls.filter(call => call.startsWith('record:'))).toHaveLength(0)
  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual(['broadcast:0'])
  expect(harness.store.values.size).toBe(0)
  const graph = await harness.repository.get(accountScope(), 'tx:rhea-near:stable-near-1')
  expect(graph.root.status).toBe('failed')
})

test('native NEAR wraps the full amount even when wNEAR is already held', async () => {
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '400' }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(review.summaries).toHaveLength(3)
  expect(harness.preparedTransactions[0]).toMatchObject({
    receiverId: 'wrap.near',
    actions: [{ methodName: 'near_deposit', gas: '50000000000000', depositYocto: '1000' }]
  })
})
test('unrelated NEAR FT skips wNEAR funding and mismatched wrap bindings fail before signing', async () => {
  const otherAsset = binding()
  otherAsset.origin.assetId = 'near:mainnet/nep141:usdc.near'
  otherAsset.origin.protocolAssetId = 'nep141:usdc.near'
  const otherPlan = { ...plan(), tokenIn: 'usdc.near' }
  const otherHarness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return otherPlan
      }
    }
  })
  await otherHarness.coordinator.prepare(otherAsset.quoteHandle, otherAsset)
  expect(otherHarness.calls).not.toContain('wrapped-balance')
  expect(otherHarness.preparedTransactions).toHaveLength(2)

  const wrongFtSource = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return plan()
      }
    }
  })
  await expect(
    wrongFtSource.coordinator.prepare(otherAsset.quoteHandle, otherAsset)
  ).rejects.toThrow(/quote source does not match/)

  for (const changed of [
    { origin: { ...binding().origin, protocolAssetId: 'nep141:usdc.near' } },
    { origin: { ...binding().origin, chainId: 'near:testnet' } }
  ]) {
    const invalid = { ...binding(), ...changed }
    const harness = createHarness()
    await expect(harness.coordinator.prepare(invalid.quoteHandle, invalid)).rejects.toThrow()
    expect(harness.calls).not.toContain('prepare:0')
  }
  const wrongSource = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn: 'native' }
      }
    }
  })
  await expect(wrongSource.coordinator.prepare(binding().quoteHandle, binding())).rejects.toThrow(
    /quote source does not match/
  )
})

test('External NEAR review rejects a changed wrap.near quote source before confirmation', async () => {
  let tokenIn = 'wrap.near'
  const harness = createHarness({
    external: true,
    service: {
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn }
      }
    }
  })
  const review = await harness.coordinator.prepare(binding().quoteHandle, binding())
  tokenIn = 'native'
  await expect(
    harness.coordinator.confirm(binding().quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/quote source does not match/)
  expect(harness.calls).not.toContain('confirm:0')
})

test('native NEAR records the final swap hash after broadcasting the wrap', async () => {
  let confirmed = 0
  const hashes = [...sourceHashes, `${'1'.repeat(31)}3`]
  const payloads = ['AQ==', 'Ag==', 'Aw==']
  const harness = createHarness({
    signer: {
      async confirm() {
        const index = confirmed++
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: payloads[index] },
          transactionId: hashes[index]
        }
      }
    },
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      },
      async broadcastSignedTransactionAndWait(transaction) {
        const index = payloads.indexOf(transaction)
        harness.calls.push(`broadcast:${index}`)
        return {
          transaction: { hash: hashes[index] },
          status: { SuccessValue: '' },
          receipts_outcome: []
        }
      },
      async broadcastSignedTransaction(transaction) {
        const result = await this.broadcastSignedTransactionAndWait(transaction)
        return result.transaction.hash
      }
    }
  })
  const review = await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  const result = await harness.coordinator.confirm(
    binding(true).quoteHandle,
    review.payloadFingerprint
  )

  expect(result.graph.segments.filter(segment => segment.role === 'origin')).toHaveLength(3)
  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([
    'broadcast:0',
    'broadcast:1',
    'broadcast:2'
  ])
  expect(harness.calls).toContain(`record:${hashes[2]}`)
  expect(harness.calls.indexOf('broadcast:2')).toBeLessThan(
    harness.calls.indexOf(`record:${hashes[2]}`)
  )
})

test('native NEAR deposits the full amount when existing wNEAR already covers it', async () => {
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '1000' }
      }
    }
  })
  await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(harness.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'wrap.near',
    'router.near',
    'recipient.near'
  ])
  expect(harness.preparedTransactions[0].actions[0]).toMatchObject({
    methodName: 'near_deposit',
    depositYocto: '1000'
  })
})

function nearActionCost(gas = '0') {
  return { executionGas: gas, sendNotSirGas: gas, sendSirGas: gas }
}

function nearCostConfig(minGasPurchasePriceRaw = '100000000') {
  return {
    chainId: 'mainnet',
    minGasPurchasePriceRaw,
    accountCreationChargeRaw: '0',
    storageAmountPerByteRaw: '10000000000000000000',
    actionReceiptCreation: nearActionCost(),
    transfer: nearActionCost(),
    createAccount: nearActionCost(),
    addFullAccessKey: nearActionCost(),
    functionCall: nearActionCost(),
    functionCallPerByte: nearActionCost()
  }
}

function nearAccount(accountId, amountRaw) {
  return {
    accountId,
    amountRaw,
    lockedRaw: '0',
    storageUsage: 0,
    codeHash: '1'.repeat(32),
    blockHash: '1'.repeat(32),
    blockHeight: 1
  }
}

test('native NEAR does not wrap when the minimum gas price makes the batch unaffordable', async () => {
  const balanceBetweenSpotAndMinimum = '20000000000000000000000'
  const unaffordableRpc = {
    async getFungibleTokenBalance() {
      return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
    },
    async isFungibleTokenAccountRegistered() {
      return false
    },
    async getGasPrice() {
      return '100000000'
    },
    async getNativeTransferCostConfig() {
      return nearCostConfig('1000000000')
    },
    async getAccount(accountId) {
      return nearAccount(accountId, balanceBetweenSpotAndMinimum)
    }
  }
  const prepareHarness = createHarness({ rpc: unaffordableRpc })
  await expect(
    prepareHarness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  ).rejects.toThrow(/^Not enough NEAR\. Available .+ NEAR\. Required .+ NEAR\.$/)
  expect(prepareHarness.calls).not.toContain('prepare:0')
  expect(prepareHarness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([])
  expect(prepareHarness.store.values.size).toBe(0)

  let amountRaw = '9'.repeat(30)
  const confirmHarness = createHarness({
    rpc: {
      ...unaffordableRpc,
      async getAccount(accountId) {
        return nearAccount(accountId, amountRaw)
      }
    }
  })
  const review = await confirmHarness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(confirmHarness.preparedTransactions[0].actions[0].methodName).toBe('near_deposit')
  amountRaw = balanceBetweenSpotAndMinimum
  await expect(
    confirmHarness.coordinator.confirm(binding(true).quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/^Not enough NEAR\. Available .+ NEAR\. Required .+ NEAR\.$/)
  expect(confirmHarness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([])
  expect(confirmHarness.store.values.size).toBe(0)

  // Gas Station defers only the prepaid gas check. A deposit shortfall still stops signing.
  const deposits = 1_250_000_000_000_000_001_002n
  for (const [confirmBalance, accepted] of [
    [deposits, true],
    [deposits - 1n, false]
  ]) {
    amountRaw = deposits.toString()
    const station = createHarness({
      rpc: {
        ...unaffordableRpc,
        async getAccount(accountId) {
          return nearAccount(accountId, amountRaw)
        }
      },
      signer: {
        async confirm() {
          station.calls.push('station-confirm')
          throw new Error('signer reached')
        }
      }
    })
    const stationReview = await station.coordinator.prepare(
      binding(true).quoteHandle,
      binding(true),
      'main',
      { stationPaysGas: true }
    )
    await expect(
      station.coordinator.readPendingFunding(binding(true).quoteHandle)
    ).resolves.toEqual({
      depositsRaw: deposits.toString(),
      transactionCount: station.preparedTransactions.length
    })
    amountRaw = confirmBalance.toString()
    await expect(
      station.coordinator.confirm(binding(true).quoteHandle, stationReview.payloadFingerprint, {
        validate: async () => {},
        stationPaysGas: true
      })
    ).rejects.toThrow(accepted ? 'signer reached' : /^Not enough NEAR\./)
    expect(station.calls.includes('station-confirm')).toBe(accepted)
  }
})

test('an inactive NEAR sender can be reviewed with Gas Station but never signed', async () => {
  const main = 'aa'.repeat(32)
  const pea = 'bb'.repeat(32)
  const review = { stationPaysGas: true, allowInactiveSender: true }
  const setup = ({
    signerId,
    source = { kind: 'software' },
    mainId = main,
    mainKey,
    active = []
  }) => {
    const senderBinding = { ...usdtBinding(), sender: signerId }
    const harness = createHarness({
      service: {
        async readNearTransactionBatchPlan() {
          const quoted = plan()
          return {
            ...quoted,
            tokenIn: 'usdt.tether-token.near',
            transactions: quoted.transactions.map(item => ({ ...item, signerId }))
          }
        },
        async readQuoteSecurityContext() {
          return { request: { sender: signerId } }
        }
      },
      deriveNearPea: async () => ({ address: pea }),
      loadContext: async () => {
        const context = activeContext()
        return {
          ...context,
          publicKey: mainKey ?? implicitKey(mainId),
          keyDomainSource: source,
          chainAccount: {
            ...context.chainAccount,
            identity: { kind: 'account-identifier', value: mainId }
          }
        }
      },
      rpc: {
        async getFungibleTokenBalance(contractId, accountId) {
          return { contractId, accountId, amountRaw: '5000' }
        },
        async getAccount(accountId) {
          return active.includes(accountId) ? nearAccount(accountId, '9'.repeat(30)) : null
        },
        async getAccessKey(accountId, requestedKey) {
          return active.includes(accountId)
            ? {
                accountId,
                publicKey: requestedKey,
                nonce: '40',
                permission: { kind: 'full-access' },
                blockHash: '1'.repeat(32),
                blockHeight: 10
              }
            : null
        },
        async getFinalBlock() {
          return { hash: '1'.repeat(32), height: 10, timestampNanosec: '1', gasPriceRaw: '1' }
        }
      }
    })
    return {
      harness,
      prepare: (mode, options) =>
        harness.coordinator.prepare(senderBinding.quoteHandle, senderBinding, mode, options)
    }
  }

  // Activation follows the actual sender, whatever the state of the other account.
  for (const [mode, signerId, active] of [
    ['main', main, [pea]],
    ['private', pea, [main]]
  ]) {
    const { harness, prepare } = setup({ signerId, active })
    await expect(prepare(mode, { stationPaysGas: true })).rejects.toThrow()
    const prepared = await prepare(mode, review)
    expect(harness.preparedTransactions.every(item => item.signerId === signerId)).toBe(true)
    await expect(
      harness.coordinator.readPendingFunding(binding().quoteHandle)
    ).resolves.toMatchObject({ inactiveSenderFeeRaw: prepared.maximumFeeYocto })
    await expect(
      harness.coordinator.confirm(binding().quoteHandle, prepared.payloadFingerprint, {
        validate: async () => {},
        stationPaysGas: true
      })
    ).rejects.toThrow(/not active/)
    expect(harness.calls.filter(call => /^(confirm|broadcast):/.test(call))).toEqual([])
  }

  for (const [mode, signerId, active] of [
    ['main', main, [main]],
    ['private', pea, [pea]]
  ]) {
    const { harness, prepare } = setup({ signerId, active })
    await prepare(mode, review)
    expect(harness.preparedTransactions[0]).toMatchObject({ signerId, nonce: '41' })
    expect(await harness.coordinator.readPendingFunding(binding().quoteHandle)).not.toHaveProperty(
      'inactiveSenderFeeRaw'
    )
  }

  for (const rejected of [
    { signerId: main, source: { kind: 'hardware', vendor: 'ledger', capabilities: ['near'] } },
    { signerId: main, source: { kind: 'private-key', chainFamily: 'near' } },
    { signerId: sender, mainId: sender, mainKey: activeContext().publicKey }
  ]) {
    const { harness, prepare } = setup(rejected)
    await expect(prepare('main', review)).rejects.toThrow()
    expect(harness.preparedTransactions).toEqual([])
  }
})

test('native NEAR fails before signing when the account cannot pay the wrap', async () => {
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      },
      async isFungibleTokenAccountRegistered() {
        return false
      },
      async getAccount(accountId) {
        return nearAccount(accountId, '1')
      }
    }
  })
  await expect(
    harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  ).rejects.toThrow(/^Not enough NEAR\. Available .+ NEAR\. Required .+ NEAR\.$/)
  expect(harness.calls).not.toContain('prepare:0')
  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([])
  expect(harness.store.values.size).toBe(0)
})

test('native NEAR does not broadcast a signed wrap after the balance drops', async () => {
  let amountRaw = '9'.repeat(30)
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      },
      async isFungibleTokenAccountRegistered() {
        return false
      },
      async getAccount(accountId) {
        return nearAccount(accountId, amountRaw)
      }
    }
  })
  const review = await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(harness.preparedTransactions[0].actions[0].methodName).toBe('near_deposit')
  amountRaw = '1'
  await expect(
    harness.coordinator.confirm(binding(true).quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow(/^Not enough NEAR\. Available .+ NEAR\. Required .+ NEAR\.$/)
  expect(harness.calls.filter(call => call.startsWith('broadcast:'))).toEqual([])
  expect(harness.store.values.size).toBe(0)
})

test('native NEAR swap of 0.2 ignores duplicated deposits without cutting transfer-call gas', async () => {
  const amount = '200000000000000000000000'
  const nativePlan = plan()
  nativePlan.tokenIn = 'near'
  nativePlan.amountIn = amount
  nativePlan.transactions = [
    {
      signerId: sender,
      receiverId: 'router.near',
      actions: [
        {
          type: 'FunctionCall',
          params: {
            methodName: 'ft_transfer_call',
            args: { receiver_id: 'router.near', amount, msg: '' },
            gas: '300000000000000',
            deposit: amount
          }
        }
      ]
    },
    {
      signerId: sender,
      receiverId: 'someone.near',
      actions: [{ type: 'Transfer', params: { deposit: amount } }]
    }
  ]
  const nativeBinding = binding(true)
  nativeBinding.originAmountRaw = amount
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      },
      async isFungibleTokenAccountRegistered() {
        return true
      },
      async getGasPrice() {
        return '100000000'
      },
      async getNativeTransferCostConfig() {
        return nearCostConfig('1000000000')
      },
      async getAccount(accountId) {
        return nearAccount(accountId, '795019000000000000000000')
      }
    },
    service: {
      async readNearTransactionBatchPlan() {
        return nativePlan
      }
    }
  })

  await harness.coordinator.prepare(nativeBinding.quoteHandle, nativeBinding)

  const actions = harness.preparedTransactions.flatMap(transaction => transaction.actions)
  expect(actions.map(action => action.methodName)).toEqual(['near_deposit', 'ft_transfer_call'])
  expect(actions[0]).toMatchObject({ depositYocto: amount, gas: '50000000000000' })
  expect(actions[1]).toMatchObject({ depositYocto: '1', gas: '300000000000000' })
})

test('native NEAR accepts a sufficient first backend wrap without duplicating it', async () => {
  const wrappedPlan = plan()
  wrappedPlan.transactions.unshift({
    signerId: sender,
    receiverId: 'wrap.near',
    actions: [
      {
        type: 'FunctionCall',
        params: { methodName: 'near_deposit', args: {}, gas: '50000000000000', deposit: '1000' }
      }
    ]
  })
  const harness = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      }
    },
    service: {
      async readNearTransactionBatchPlan() {
        return wrappedPlan
      }
    }
  })
  await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(harness.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'wrap.near',
    'router.near',
    'recipient.near'
  ])
})

test('native NEAR replaces a short well-formed wrap and rejects an ambiguous one', async () => {
  const short = plan()
  short.transactions.unshift({
    signerId: sender,
    receiverId: 'wrap.near',
    actions: [
      {
        type: 'FunctionCall',
        params: { methodName: 'near_deposit', args: {}, gas: '50000000000000', deposit: '999' }
      }
    ]
  })
  const replacement = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      }
    },
    service: {
      async readNearTransactionBatchPlan() {
        return short
      }
    }
  })
  await replacement.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(replacement.preparedTransactions[0].actions[0]).toMatchObject({
    methodName: 'near_deposit',
    depositYocto: '1000'
  })
  expect(replacement.calls).toContain('prepare:0')

  const unregisteredPlan = plan()
  unregisteredPlan.transactions.unshift({
    signerId: sender,
    receiverId: 'wrap.near',
    actions: [
      {
        type: 'FunctionCall',
        params: { methodName: 'near_deposit', args: {}, gas: '50000000000000', deposit: '1000' }
      }
    ]
  })
  const unregistered = createHarness({
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      },
      async isFungibleTokenAccountRegistered() {
        return false
      }
    },
    service: {
      async readNearTransactionBatchPlan() {
        return unregisteredPlan
      }
    }
  })
  await unregistered.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(unregistered.preparedTransactions[0].actions[0]).toMatchObject({
    methodName: 'near_deposit',
    depositYocto: '1250000000000000001000'
  })

  for (const { deposit, args, receiverId, position, gas = '50000000000000' } of [
    { deposit: '1000', args: { unexpected: true }, receiverId: 'wrap.near', position: 'first' },
    { deposit: '1000', args: {}, receiverId: 'other.near', position: 'first' },
    { deposit: '1000', args: {}, receiverId: 'wrap.near', position: 'last' },
    { deposit: '1000', args: {}, receiverId: 'wrap.near', position: 'first', gas: '1' }
  ]) {
    const wrappedPlan = plan()
    const transaction = {
      signerId: sender,
      receiverId,
      actions: [
        {
          type: 'FunctionCall',
          params: { methodName: 'near_deposit', args, gas, deposit }
        }
      ]
    }
    if (position === 'first') wrappedPlan.transactions.unshift(transaction)
    else wrappedPlan.transactions.push(transaction)
    const harness = createHarness({
      rpc: {
        async getFungibleTokenBalance() {
          return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
        },
        async isFungibleTokenAccountRegistered() {
          return true
        }
      },
      service: {
        async readNearTransactionBatchPlan() {
          return wrappedPlan
        }
      }
    })
    await expect(
      harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
    ).rejects.toThrow(/existing wrap/)
    expect(harness.calls).not.toContain('prepare:0')
  }
})

test('native NEAR refuses missing funding data and a mismatched quote source', async () => {
  for (const rpc of [
    {
      async getFungibleTokenBalance() {
        throw new Error('balance unavailable')
      }
    },
    {
      async isFungibleTokenAccountRegistered() {
        throw new Error('registration unavailable')
      }
    },
    {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: 'other.near', amountRaw: '0' }
      }
    }
  ]) {
    const harness = createHarness({ rpc })
    await expect(
      harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
    ).rejects.toThrow()
    expect(harness.calls).not.toContain('prepare:0')
  }
  const wrongSource = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn: 'fake.near' }
      }
    }
  })
  await expect(
    wrongSource.coordinator.prepare(binding(true).quoteHandle, binding(true))
  ).rejects.toThrow(/quote source does not match/)
  expect(wrongSource.calls).not.toContain('prepare:0')
})

test('explicit backend signer must match the active NEAR account', async () => {
  const mismatched = plan()
  mismatched.transactions[0].signerId = 'other.near'
  const harness = createHarness({
    service: {
      async readNearTransactionBatchPlan() {
        return mismatched
      }
    }
  })
  await expect(harness.coordinator.prepare(binding().quoteHandle, binding())).rejects.toThrow(
    /binding does not match/
  )
  expect(harness.calls).not.toContain('prepare:0')
})

test('reads the direct NEAR network fee separately from the native hold', async () => {
  const quoteContext = {
    async readQuoteSecurityContext() {
      return { request: { sender } }
    }
  }
  const gasPrice = 100_000_000n
  const prepaidGas = 1_000_000_000_000n + 30_000_000_000_000n
  const displayedGas = 2_000_000_000_000n
  const harness = createHarness({ service: quoteContext })
  await expect(
    harness.coordinator.readNearDirectNetworkFee(binding().quoteHandle, sender)
  ).resolves.toBe((displayedGas * gasPrice).toString())
  expect(BigInt(displayedGas) < prepaidGas).toBe(true)
  expect(harness.calls).not.toContain('access-key')
  expect(harness.calls).not.toContain('native-balance')

  const shortfall = createHarness({
    service: quoteContext,
    rpc: {
      async getFungibleTokenBalance() {
        return { contractId: 'wrap.near', accountId: sender, amountRaw: '0' }
      }
    }
  })
  await expect(
    shortfall.coordinator.readNearDirectNetworkFee(binding().quoteHandle, sender)
  ).resolves.toBe(((displayedGas + 1_000_000_000_000n) * gasPrice).toString())

  const usdt = createHarness({
    service: {
      ...quoteContext,
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn: 'usdt.tether-token.near' }
      }
    }
  })
  await expect(
    usdt.coordinator.readNearDirectNetworkFee(binding().quoteHandle, sender)
  ).resolves.toBe((displayedGas * gasPrice).toString())
  expect(usdt.calls).not.toContain('wrapped-balance')
  expect(usdt.calls).not.toContain('access-key')
})

test('public-private-send signs one memo-free NEAR direct deposit', async () => {
  const depositAddress = 'ab'.repeat(32)
  const directService = (purpose, extras = {}) => ({
    async readPreparedBuild() {
      return {
        request: { confidentiality: 'basic' },
        fromChain: 'near',
        toChain: 'near',
        amountIn: '1000',
        estimatedOut: extras.estimatedOut ?? '990',
        raw: extras.raw ?? {},
        execution: { depositAddress: extras.depositAddress ?? depositAddress },
        deposit: { depositAddress: extras.depositAddress ?? depositAddress }
      }
    },
    async readQuoteSecurityContext() {
      return {
        scope: { purpose },
        request: {
          sender,
          recipient: extras.recipient ?? 'bob.near',
          amountIn: extras.requestAmount ?? '1000',
          ...(extras.swapType ? { swapType: extras.swapType } : {})
        }
      }
    },
    ...(extras.service ?? {})
  })
  const registered = {
    async isTransferRecipientRegistered() {
      return true
    }
  }
  for (const purpose of ['public-private-send', 'public-private-move']) {
    const harness = createHarness({
      service: directService(purpose),
      rpc: registered
    })
    await harness.coordinator.prepare(binding(true).quoteHandle, binding(true))
    expect(harness.preparedTransactions).toHaveLength(1)
    expect(harness.preparedTransactions[0].receiverId).toBe('wrap.near')
    expect(harness.preparedTransactions[0].actions.map(action => action.methodName)).toEqual([
      'ft_transfer'
    ])
  }

  // Fee coverage: the request holds the recipient amount and the deposit pays the larger debit.
  const cover = { swapType: 'EXACT_OUTPUT', requestAmount: '990' }
  const covered = createHarness({
    service: directService('public-private-send', cover),
    rpc: registered
  })
  await covered.coordinator.prepare(binding(true).quoteHandle, binding(true))
  expect(covered.preparedTransactions).toHaveLength(1)
  const [coveredTransfer] = covered.preparedTransactions[0].actions
  expect(JSON.parse(Buffer.from(coveredTransfer.args, 'base64').toString())).toMatchObject({
    receiver_id: depositAddress,
    amount: '1000'
  })

  for (const mismatch of [{ ...cover, estimatedOut: '989' }, { requestAmount: '990' }]) {
    const rejected = createHarness({
      service: directService('public-private-send', mismatch),
      rpc: registered
    })
    await expect(
      rejected.coordinator.prepare(binding(true).quoteHandle, binding(true))
    ).rejects.toThrow('Confidential NEAR deposit does not match its quote')
    expect(rejected.calls).not.toContain('prepare:0')
  }

  const usdtBinding = {
    ...binding(),
    origin: {
      chainId: 'near:mainnet',
      assetId: 'near:mainnet/nep141:usdt.tether-token.near',
      protocolChainId: 'near',
      protocolAssetId: 'nep141:usdt.tether-token.near'
    }
  }
  const usdt = createHarness({
    service: {
      ...directService('public-private-send'),
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn: 'usdt.tether-token.near' }
      }
    },
    rpc: {
      async getFungibleTokenBalance(contractId, accountId) {
        return { contractId, accountId, amountRaw: '5000' }
      },
      ...registered
    }
  })
  await usdt.coordinator.prepare(usdtBinding.quoteHandle, usdtBinding)
  expect(usdt.preparedTransactions).toHaveLength(1)
  expect(usdt.preparedTransactions[0].receiverId).toBe('usdt.tether-token.near')
  expect(usdt.preparedTransactions[0].actions.map(action => action.methodName)).toEqual([
    'ft_transfer'
  ])

  const unchanged = createHarness({ service: directService('wallet-swap') })
  await unchanged.coordinator.prepare(binding().quoteHandle, binding())
  expect(unchanged.preparedTransactions.map(transaction => transaction.receiverId)).toEqual([
    'router.near',
    'recipient.near'
  ])

  const memo = createHarness({
    service: directService('public-private-send', { raw: { memo: 'note' } })
  })
  await expect(memo.coordinator.prepare(binding(true).quoteHandle, binding(true))).rejects.toThrow(
    NEAR_MOVE_MEMO
  )
  expect(memo.calls).not.toContain('prepare:0')

  const unusable = createHarness({
    service: directService('public-private-send', { depositAddress: 'bob.near' })
  })
  await expect(
    unusable.coordinator.prepare(binding(true).quoteHandle, binding(true))
  ).rejects.toThrow(NEAR_MOVE_DEPOSIT_ADDRESS)
  expect(unusable.calls).not.toContain('prepare:0')
})

function usdtBinding() {
  return {
    ...binding(),
    origin: {
      chainId: 'near:mainnet',
      assetId: 'near:mainnet/nep141:usdt.tether-token.near',
      protocolChainId: 'near',
      protocolAssetId: 'nep141:usdt.tether-token.near'
    }
  }
}

function quoteSenderService() {
  return {
    async readQuoteSecurityContext() {
      return { request: { sender } }
    },
    async readNearTransactionBatchPlan() {
      return { ...plan(), tokenIn: 'usdt.tether-token.near' }
    }
  }
}

test('NEAR batch review prices the transactions that will be signed', async () => {
  const harness = createHarness({ service: quoteSenderService() })
  const review = await harness.coordinator.prepare(usdtBinding().quoteHandle, usdtBinding())
  const quotedFee = await harness.coordinator.readNearDirectNetworkFee(
    usdtBinding().quoteHandle,
    sender
  )
  expect(review.networkFeeYocto).toBe(quotedFee)
  expect(review.networkFeeYocto).toBe((2_000_000_000_000n * 100_000_000n).toString())
  expect(BigInt(review.maximumFeeYocto) >= BigInt(review.networkFeeYocto)).toBe(true)
  const prepaid = createHarness({
    service: quoteSenderService(),
    rpc: {
      async getGasPrice() {
        return '100000000'
      },
      async getNativeTransferCostConfig() {
        return nearCostConfig('1000000000')
      }
    }
  })
  const prepaidReview = await prepaid.coordinator.prepare(usdtBinding().quoteHandle, usdtBinding())
  expect(BigInt(prepaidReview.maximumFeeYocto) > BigInt(prepaidReview.networkFeeYocto)).toBe(true)
})

test('token NEAR swaps cap attached gas before signing', async () => {
  const oversized = {
    ...plan(),
    tokenIn: 'usdt.tether-token.near',
    transactions: [
      {
        signerId: sender,
        receiverId: 'usdt.tether-token.near',
        actions: [
          {
            type: 'FunctionCall',
            params: {
              methodName: 'ft_transfer_call',
              args: { receiver_id: 'router.near', amount: '1000', msg: '' },
              gas: '400000000000000',
              deposit: '1'
            }
          }
        ]
      }
    ]
  }
  const harness = createHarness({
    service: {
      async readQuoteSecurityContext() {
        return { request: { sender } }
      },
      async readNearTransactionBatchPlan() {
        return oversized
      }
    }
  })
  await harness.coordinator.prepare(usdtBinding().quoteHandle, usdtBinding())
  expect(harness.preparedTransactions[0].actions[0]).toMatchObject({
    methodName: 'ft_transfer_call',
    gas: '300000000000000'
  })
})

test('public-private-send prices the rewritten deposit instead of the quote plan', async () => {
  const depositAddress = 'ab'.repeat(32)
  const costs = {
    ...nearCostConfig(),
    functionCall: { executionGas: '1', sendNotSirGas: '0', sendSirGas: '0' },
    functionCallPerByte: { executionGas: '1', sendNotSirGas: '0', sendSirGas: '0' }
  }
  const harness = createHarness({
    service: {
      async readPreparedBuild() {
        return {
          request: { confidentiality: 'basic' },
          fromChain: 'near',
          toChain: 'near',
          amountIn: '1000',
          estimatedOut: '990',
          raw: {},
          execution: { depositAddress },
          deposit: { depositAddress }
        }
      },
      async readQuoteSecurityContext() {
        return {
          scope: { purpose: 'public-private-send' },
          request: { sender, recipient: 'bob.near', amountIn: '1000' }
        }
      },
      async readNearTransactionBatchPlan() {
        return { ...plan(), tokenIn: 'usdt.tether-token.near' }
      }
    },
    rpc: {
      async getFungibleTokenBalance(contractId, accountId) {
        return { contractId, accountId, amountRaw: '5000' }
      },
      async isTransferRecipientRegistered() {
        return true
      },
      async getNativeTransferCostConfig() {
        return costs
      }
    }
  })
  const review = await harness.coordinator.prepare(usdtBinding().quoteHandle, usdtBinding())
  const signed = harness.preparedTransactions[0].actions[0]
  const rewrittenFee = nearExpectedNetworkFeeFromConfig({
    gasPriceYocto: 100_000_000n,
    costs,
    selfReceiver: false,
    actions: [
      {
        kind: 'function-call',
        methodName: 'ft_transfer',
        argsByteLength: nearFunctionCallArgBytes('ft_transfer', {
          receiver_id: depositAddress,
          amount: '1000'
        }),
        attachedGas: BigInt(signed.gas)
      }
    ]
  }).toString()
  const quotedFee = await harness.coordinator.readNearDirectNetworkFee(
    usdtBinding().quoteHandle,
    sender
  )
  expect(harness.preparedTransactions).toHaveLength(1)
  expect(signed.methodName).toBe('ft_transfer')
  expect(review.networkFeeYocto).toBe(rewrittenFee)
  expect(review.networkFeeYocto).not.toBe(quotedFee)
})

test('NEAR batch review rejects a missing or non-canonical network fee', () => {
  const review = {
    quoteHandle: 'rhea-quote:near-one',
    executionId: 'execution-near-one',
    chainId: 'near:mainnet',
    sender,
    summaries: [{}],
    payloadFingerprint: 'a'.repeat(64),
    expiresAt: 5_000,
    maximumFeeYocto: '500',
    storageReserveYocto: '1000',
    attachedDepositsYocto: '1'
  }
  expect(() => parseRheaSwapNearTransactionBatchReview(review)).toThrow(/invalid fields/)
  for (const networkFeeYocto of ['01', '-1', '1.0', '']) {
    expect(() => parseRheaSwapNearTransactionBatchReview({ ...review, networkFeeYocto })).toThrow(
      /network fee/
    )
  }
  expect(() =>
    parseRheaSwapNearTransactionBatchReview({
      ...review,
      networkFeeYocto: '500',
      maximumFeeYocto: '01'
    })
  ).toThrow(/maximum fee/)
})

test('does not reuse batch funding after the refund account or source asset changes', () => {
  const source = {
    family: 'near',
    sourceAssetId: 'near:mainnet/slip44:397',
    refundAddress: 'first.near',
    asset: { asset: { kind: 'native' } },
    networkFeeAsset: { balance: { availableRaw: '1000' } }
  }
  const input = {
    source,
    preview: {
      kind: 'batch',
      sourceAssetId: source.sourceAssetId,
      refundAddress: source.refundAddress,
      maximumNetworkFee: '100',
      storageReserve: '10',
      attachedDeposits: '1'
    },
    signing: null,
    prepared: null,
    tier: 'standard',
    crossChain: { quotedRaw: '900' }
  }
  expect(publicSendFees(input).amountRaw).not.toBeNull()
  for (const change of [{ refundAddress: 'second.near' }, { sourceAssetId: 'nep141:wrap.near' }]) {
    expect(publicSendFees({ ...input, source: { ...source, ...change } }).amountRaw).toBeNull()
  }
})

test('formats a NEAR batch network fee for the confirmation page', () => {
  expect(getNearBatchNetworkFee('100000000000000000000', { decimals: 24, symbol: 'NEAR' })).toEqual(
    {
      amount: '0.0001',
      symbol: 'NEAR'
    }
  )
})

test('refreshes NEAR chain balances after a direct wrap is accepted', async () => {
  const refreshes = []
  const harness = createHarness({
    directPending: createStore(),
    refreshChainBalances: async request => {
      refreshes.push(request)
    }
  })
  const { kind, review } = await harness.client.prepareExecution(exchange)
  expect(kind).toBe('exchange')
  expect(review.quoteHandle).toBe(exchangeId)
  const result = await harness.client.confirmExecution(
    review.quoteHandle,
    review.payloadFingerprint
  )
  expect(result.sourceHash).toBe(sourceHashes[0])
  expect(refreshes).toEqual([
    {
      scope: { keyDomainId: 'wallet:near', accountId: 'account:near' },
      chainIds: ['near:mainnet']
    }
  ])
})

test('records a direct wrap when the commit request times out after the chain has seen it', async () => {
  const harness = createHarness({
    directPending: createStore(),
    rpc: {
      async broadcastSignedTransactionAndWait() {
        throw new NearRpcError('timeout', 'NEAR RPC request timed out')
      },
      async getTransactionStatus() {
        return { status: 'confirming' }
      }
    }
  })
  const review = await harness.coordinator.direct.prepare(exchangeId, exchange)
  const result = await harness.coordinator.direct.confirm(
    review.quoteHandle,
    review.payloadFingerprint
  )
  expect(result.sourceHash).toBe(sourceHashes[0])
})

test('refreshes only after recovering a timed-out direct wrap without rebroadcasting', async () => {
  const refreshes = []
  let status = 'unknown'
  let broadcasts = 0
  const harness = createHarness({
    directPending: createStore(),
    refreshChainBalances: async request => {
      refreshes.push(request)
    },
    rpc: {
      async broadcastSignedTransactionAndWait() {
        broadcasts += 1
        throw new Error('broadcast failed')
      },
      async getTransactionStatus() {
        return { status }
      }
    }
  })
  const review = await harness.coordinator.direct.prepare(exchangeId, exchange)
  await expect(
    harness.coordinator.direct.confirm(review.quoteHandle, review.payloadFingerprint)
  ).rejects.toThrow('NEAR wrap exchange is signed and waiting to broadcast')
  expect(refreshes).toEqual([])
  harness.setNow(6_000)
  status = 'executed'
  expect(await harness.coordinator.direct.recoverSigned()).toBe(1)
  expect(broadcasts).toBe(1)
  expect(harness.calls.filter(call => call.startsWith('confirm:'))).toHaveLength(1)
  expect(refreshes).toEqual([{ scope: accountScope(), chainIds: ['near:mainnet'] }])
})

test('resolves a direct wrap when the chain balance refresh rejects', async () => {
  const harness = createHarness({
    directPending: createStore(),
    refreshChainBalances: async () => {
      throw new Error('refresh failed')
    }
  })
  const review = await harness.coordinator.direct.prepare(exchangeId, exchange)
  const result = await harness.coordinator.direct.confirm(
    review.quoteHandle,
    review.payloadFingerprint
  )
  expect(result.sourceHash).toBe(sourceHashes[0])
})

test('persists a direct wrap as one swap and reuses it on confirm', async () => {
  const directPending = createStore()
  const retained = []
  const originalDelete = directPending.delete.bind(directPending)
  directPending.delete = async handle => {
    retained.push(directPending.values.get(handle))
    return originalDelete(handle)
  }
  const harness = createHarness({ directPending })
  const originalCreate = harness.repository.create.bind(harness.repository)
  harness.repository.create = async value => {
    assertPersistableTransactionGraph(value)
    return originalCreate(value)
  }
  const review = await harness.coordinator.direct.prepare(exchangeId, exchange)
  const result = await harness.coordinator.direct.confirm(
    review.quoteHandle,
    review.payloadFingerprint
  )
  const transactionId = `tx:near-wrap:${review.quoteHandle.slice('near-wrap:'.length)}`
  const graph = await harness.repository.get(accountScope(), transactionId)
  assertPersistableTransactionGraph(graph)

  expect(result).toMatchObject({
    exchangeId: review.quoteHandle,
    sourceHash: sourceHashes[0],
    transactionId
  })
  expect(graph?.root.kind).toBe('swap')
  expect(graph?.root.status === 'broadcast' || graph?.root.status === 'confirming').toBe(true)
  expect(graph?.root.intent).toMatchObject({
    schemaVersion: 1,
    direction: 'outgoing',
    primaryAmount: { assetId: 'near:mainnet/slip44:397', amountRaw: '1000' },
    counterAmount: { assetId: 'near:mainnet/nep141:wrap.near', amountRaw: '1000' },
    sender: { chainId: 'near:mainnet', address: sender },
    recipient: { chainId: 'near:mainnet', address: sender }
  })
  expect(graph?.root.intent.protocol).toBeUndefined()
  expect(
    graph?.segments.map(segment => ({
      role: segment.role,
      hash: segment.evidence?.transactionHash,
      requiredForFinality: segment.requiredForFinality
    }))
  ).toEqual([{ role: 'origin', hash: sourceHashes[0], requiredForFinality: true }])
  expect(harness.calls.some(call => call.startsWith('record:') || call === 'report')).toBe(false)
  expect(directPending.values.size).toBe(0)

  await directPending.put(retained[0])
  const again = await harness.coordinator.direct.confirm(
    review.quoteHandle,
    review.payloadFingerprint
  )
  const listed = await harness.repository.list({ scope: accountScope(), limit: 20 })

  expect(again.transactionId).toBe(transactionId)
  expect(harness.calls.filter(call => call === 'broadcast:0')).toHaveLength(1)
  expect(listed).toHaveLength(1)
  expect(listed[0].root.id).toBe(transactionId)
})
