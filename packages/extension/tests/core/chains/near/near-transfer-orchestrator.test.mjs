import { test } from 'node:test'
import { expect } from '@playwright/test'
import { transactions, utils } from 'near-api-js'

import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseChainId
} from '../../../../src/core/chains/registry/index.ts'
import { nearPublicKeyFromImplicitAccountId } from '../../../../src/core/chains/near/index.ts'
import {
  ChromeSessionNearPendingTransferStore,
  computeNearTransactionFingerprint,
  NearTransferOrchestrator
} from '../../../../src/infrastructure/chains/near/index.ts'
import { InMemoryTransactionRepository } from '../../../../src/infrastructure/persistence/repositories/index.ts'

const chainId = parseChainId('near:testnet').id
const signerId = '00'.repeat(32)
const publicKey = `ed25519:${'1'.repeat(32)}`
const receiverId = 'alice.testnet'
const blockHash = '11111111111111111111111111111111'
const scope = { keyDomainId: 'key-domain:near', accountId: 'account:near:0' }
const account = {
  id: 'chain-account:near:0',
  scope: { ...scope, chainId },
  derivation: { scheme: 'slip10', path: "m/44'/397'/0'" },
  identity: { kind: 'account-identifier', value: signerId },
  createdAt: 1
}
const chains = createInitialProductChainRegistry('testnet')
const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))

function memoryStorage() {
  const values = {}
  return {
    get: async key => {
      if (key === null) return structuredClone(values)
      return Object.prototype.hasOwnProperty.call(values, key)
        ? { [key]: structuredClone(values[key]) }
        : {}
    },
    set: async entries => Object.assign(values, structuredClone(entries)),
    remove: async keys => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]
    }
  }
}

function signer(calls) {
  return {
    prepare: async (keyDomainId, payload) => {
      calls.push(['prepare', keyDomainId, payload])
      return {
        commandId: 'signing-command:near:transfer',
        chainId,
        operation: 'transaction',
        summary: {
          schema: 'near.transaction.v1',
          chainId,
          operation: 'transaction',
          review: { level: 'standard', issues: [] },
          fields: {
            signerId,
            publicKey,
            nonce: '42',
            receiverId,
            blockHash,
            actions: [{ kind: 'transfer', depositYocto: '2000000000000000000000000' }]
          }
        },
        payloadFingerprint: {
          algorithm: 'sha256',
          digestHex: await computeNearTransactionFingerprint(payload.transaction)
        },
        execution: { kind: 'internal' },
        expiresAt: 5_000
      }
    },
    confirm: async (keyDomainId, commandId, _signal, _origin, execution, resume) => {
      calls.push(['confirm', keyDomainId, commandId, execution, resume])
      return {
        kind: 'signed-payload',
        payload: { encoding: 'base64', value: 'AQ==' },
        transactionId: blockHash
      }
    },
    cancel: async (keyDomainId, commandId) => calls.push(['cancel', keyDomainId, commandId])
  }
}

function rpc(overrides = {}) {
  const account = async accountId => ({
    accountId,
    amountRaw: '5000000000000000000000000',
    lockedRaw: '0',
    storageUsage: 100,
    codeHash: blockHash,
    blockHash,
    blockHeight: 10
  })
  return {
    assertExpectedChain: async () => {},
    getAccount: account,
    getTransferRecipientAccount: account,
    getAccessKey: async (accountId, requestedPublicKey) => ({
      accountId,
      publicKey: requestedPublicKey,
      nonce: '41',
      permission: { kind: 'full-access' },
      blockHash,
      blockHeight: 10
    }),
    getGasPrice: async () => '100000000',
    getNativeTransferCostConfig: async () => ({
      chainId,
      minGasPurchasePriceRaw: '1000000000',
      accountCreationChargeRaw: '0',
      storageAmountPerByteRaw: '10000000000000000000',
      actionReceiptCreation: {
        executionGas: '108059500000',
        sendNotSirGas: '108059500000',
        sendSirGas: '108059500000'
      },
      transfer: {
        executionGas: '115123062500',
        sendNotSirGas: '115123062500',
        sendSirGas: '115123062500'
      },
      createAccount: {
        executionGas: '0',
        sendNotSirGas: '0',
        sendSirGas: '0'
      },
      addFullAccessKey: {
        executionGas: '0',
        sendNotSirGas: '0',
        sendSirGas: '0'
      },
      functionCall: {
        executionGas: '0',
        sendNotSirGas: '0',
        sendSirGas: '0'
      },
      functionCallPerByte: {
        executionGas: '0',
        sendNotSirGas: '0',
        sendSirGas: '0'
      }
    }),
    getFinalBlock: async () => ({
      hash: blockHash,
      height: 10,
      timestampNanosec: '1',
      gasPriceRaw: '100000000'
    }),
    getFungibleTokenBalance: async () => {
      throw new Error('unused')
    },
    broadcastSignedTransaction: async () => blockHash,
    ...overrides
  }
}

function harness(options = {}) {
  const calls = []
  const pendingStore = new ChromeSessionNearPendingTransferStore(memoryStorage())
  const repository = new InMemoryTransactionRepository()
  let id = 0
  const orchestrator = new NearTransferOrchestrator({
    repository,
    pendingStore,
    signer: options.signer ?? signer(calls),
    rpc: options.rpc ?? rpc(),
    assets,
    now: () => 1_000,
    createId: () => `test-${++id}`,
    onPendingBroadcast: options.onPendingBroadcast,
    canBroadcastSigned: options.canBroadcastSigned,
    onMonitoringRequired: options.onMonitoringRequired,
    deriveNearPea: options.deriveNearPea
  })
  return { orchestrator, repository, pendingStore, calls }
}

async function prepare(orchestrator) {
  return orchestrator.prepare({
    chainAccount: account,
    accountIndex: 0,
    publicKey,
    receiverId,
    depositYocto: '2000000000000000000000000'
  })
}

test('prepares, approves, signs and broadcasts a native NEAR transfer', async () => {
  let monitoringCalls = 0
  const { orchestrator, repository, pendingStore, calls } = harness({
    onMonitoringRequired: () => {
      monitoringCalls += 1
    }
  })
  const approval = await prepare(orchestrator)
  expect(approval.graph.root.status).toBe('prepared')
  expect(approval.signing.summary.fields).toMatchObject({
    signerId,
    publicKey,
    receiverId,
    nonce: '42'
  })
  await expect(repository.get(scope, approval.graph.root.id)).resolves.toBeNull()
  await expect(pendingStore.getReviewGraph(approval.graph.root.id)).resolves.toEqual(approval.graph)

  const result = await orchestrator.approve({
    scope,
    transactionId: approval.graph.root.id,
    payloadFingerprint: approval.signing.payloadFingerprint.digestHex
  })
  expect(result.status).toBe('broadcast')
  expect(result.graph.root.status).toBe('broadcast')
  expect(result.graph.segments[0].evidence.transactionHash).toBe(blockHash)
  await expect(pendingStore.get(approval.graph.root.id)).resolves.toBeNull()
  expect(calls.map(call => call[0])).toEqual(['prepare', 'confirm'])
  expect(monitoringCalls).toBe(1)
})

test('persists signed bytes before broadcast and resumes without signing twice', async () => {
  let allowBroadcast = false
  let pendingBroadcastCalls = 0
  let monitoringCalls = 0
  const testRpc = rpc({
    broadcastSignedTransaction: async () => {
      if (!allowBroadcast) throw new Error('response lost')
      return blockHash
    }
  })
  const { orchestrator, pendingStore, calls } = harness({
    rpc: testRpc,
    onPendingBroadcast: () => {
      pendingBroadcastCalls += 1
    },
    onMonitoringRequired: () => {
      monitoringCalls += 1
    }
  })
  const approval = await prepare(orchestrator)
  const first = await orchestrator.approve({
    scope,
    transactionId: approval.graph.root.id,
    payloadFingerprint: approval.signing.payloadFingerprint.digestHex
  })
  expect(first.status).toBe('signed-pending-broadcast')
  expect(monitoringCalls).toBe(0)
  expect((await pendingStore.get(approval.graph.root.id)).phase).toBe('signed')

  allowBroadcast = true
  const resumed = await orchestrator.resumeBroadcast({
    scope,
    transactionId: approval.graph.root.id
  })
  expect(resumed.status).toBe('broadcast')
  expect(monitoringCalls).toBe(1)
  expect(calls.filter(call => call[0] === 'confirm')).toHaveLength(1)
  expect(pendingBroadcastCalls).toBe(1)
})

test('keeps signed NEAR recovery pending while its account network is disabled', async () => {
  let networkEnabled = true
  let broadcastCalls = 0
  const checkedScopes = []
  const { orchestrator, pendingStore, repository } = harness({
    canBroadcastSigned: candidateScope => {
      checkedScopes.push(candidateScope)
      return networkEnabled
    },
    rpc: rpc({
      broadcastSignedTransaction: async () => {
        broadcastCalls += 1
        if (broadcastCalls === 1) throw new Error('response lost')
        return blockHash
      }
    })
  })
  const approval = await prepare(orchestrator)
  const first = await orchestrator.approve({
    scope,
    transactionId: approval.graph.root.id,
    payloadFingerprint: approval.signing.payloadFingerprint.digestHex
  })
  expect(first.status).toBe('signed-pending-broadcast')

  networkEnabled = false
  expect(await orchestrator.resumePendingBroadcasts()).toEqual({
    attempted: 1,
    broadcast: 0,
    pending: 1,
    errors: 0
  })
  expect(broadcastCalls).toBe(1)
  expect((await pendingStore.get(approval.graph.root.id)).phase).toBe('signed')
  expect((await repository.get(scope, approval.graph.root.id)).root.status).toBe('signed')

  networkEnabled = true
  expect(await orchestrator.resumePendingBroadcasts()).toEqual({
    attempted: 1,
    broadcast: 1,
    pending: 0,
    errors: 0
  })
  expect(broadcastCalls).toBe(2)
  expect(checkedScopes).toEqual([scope, scope, scope])
  await expect(pendingStore.get(approval.graph.root.id)).resolves.toBeNull()
})

test('resumes only the exact NEAR transaction bytes bound to the pending review', async () => {
  for (const nonce of [42n, 43n]) {
    const { orchestrator, pendingStore, calls } = harness()
    const approval = await prepare(orchestrator)
    const transactionId = approval.graph.root.id
    const pending = await pendingStore.get(transactionId)
    const unsigned = transactions.createTransaction(
      signerId,
      utils.PublicKey.from(publicKey),
      receiverId,
      nonce,
      [transactions.transfer(BigInt(pending.prepared.depositYocto))],
      utils.serialize.base_decode(blockHash)
    )
    const signingExecution = {
      kind: 'external',
      request: {
        encoding: 'base64',
        value: Buffer.from(transactions.encodeTransaction(unsigned)).toString('base64')
      }
    }
    await pendingStore.put({ ...pending, signingExecution })
    const result = orchestrator.approve({
      scope,
      transactionId,
      payloadFingerprint: approval.signing.payloadFingerprint.digestHex
    })
    if (nonce === 43n) {
      await expect(result).rejects.toThrow(/integrity check/)
      expect(calls.map(call => call[0])).toEqual(['prepare', 'cancel'])
    } else {
      await expect(result).resolves.toMatchObject({ status: 'broadcast' })
      expect(calls[1].slice(3)).toEqual([
        signingExecution,
        {
          accountId: scope.accountId,
          payload: calls[0][2],
          prepared: { ...approval.signing, execution: signingExecution }
        }
      ])
    }
  }
})

test('rejects a tampered persisted approval before consuming the signing command', async () => {
  const { orchestrator, pendingStore, repository, calls } = harness()
  const approval = await prepare(orchestrator)
  const pending = await pendingStore.get(approval.graph.root.id)
  await pendingStore.put({
    ...pending,
    signingSummary: {
      ...pending.signingSummary,
      fields: { ...pending.signingSummary.fields, receiverId: 'mallory.testnet' }
    }
  })
  await expect(
    orchestrator.approve({
      scope,
      transactionId: approval.graph.root.id,
      payloadFingerprint: approval.signing.payloadFingerprint.digestHex
    })
  ).rejects.toThrow(/integrity check/)
  const graph = await repository.get(scope, approval.graph.root.id)
  expect(graph).toBeNull()
  expect(calls.map(call => call[0])).toEqual(['prepare', 'cancel'])
})

test('prepares a native NEAR transfer with the derived Incognito signer', async () => {
  const peaAccountId = 'cd'.repeat(32)
  const peaPublicKey = nearPublicKeyFromImplicitAccountId(peaAccountId)
  const calls = []
  const { orchestrator, pendingStore } = harness({
    deriveNearPea: async () => ({ address: peaAccountId }),
    signer: {
      prepare: async (keyDomainId, payload) => {
        calls.push(['prepare', keyDomainId, payload])
        return {
          commandId: 'signing-command:near:transfer',
          chainId,
          operation: 'transaction',
          summary: {
            schema: 'near.transaction.v1',
            chainId,
            operation: 'transaction',
            review: { level: 'standard', issues: [] },
            fields: {
              signerId: payload.transaction.signerId,
              publicKey: peaPublicKey,
              nonce: '42',
              receiverId,
              blockHash,
              actions: [{ kind: 'transfer', depositYocto: '2000000000000000000000000' }]
            }
          },
          payloadFingerprint: {
            algorithm: 'sha256',
            digestHex: await computeNearTransactionFingerprint(payload.transaction)
          },
          execution: { kind: 'internal' },
          expiresAt: 5_000
        }
      },
      confirm: async () => ({
        kind: 'signed-payload',
        payload: { encoding: 'base64', value: 'AQ==' },
        transactionId: blockHash
      }),
      cancel: async () => {}
    }
  })
  const approval = await orchestrator.prepare({
    chainAccount: account,
    accountIndex: 0,
    publicKey,
    receiverId,
    depositYocto: '2000000000000000000000000',
    signerId: peaAccountId,
    signingKind: 'pea-near-transaction'
  })
  expect(approval.graph.root.intent.sender.address).toBe(peaAccountId)
  expect(calls[0][2]).toMatchObject({
    kind: 'pea-near-transaction',
    transaction: { signerId: peaAccountId }
  })
  expect((await pendingStore.get(approval.graph.root.id)).mode).toBe('private')

  const mismatched = harness({
    deriveNearPea: async () => ({ address: 'ef'.repeat(32) })
  })
  await expect(
    mismatched.orchestrator.prepare({
      chainAccount: account,
      accountIndex: 0,
      publicKey,
      receiverId,
      depositYocto: '2000000000000000000000000',
      signerId: peaAccountId,
      signingKind: 'pea-near-transaction'
    })
  ).rejects.toThrow(/does not match its parent account/)
})

test('does not persist a rejected NEAR approval as Activity', async () => {
  const { orchestrator, repository, pendingStore, calls } = harness()
  const approval = await prepare(orchestrator)

  const rejected = await orchestrator.reject({
    scope,
    transactionId: approval.graph.root.id
  })

  expect(rejected.root.status).toBe('failed')
  expect(rejected.root.failure.code).toBe('user-rejected')
  await expect(repository.get(scope, approval.graph.root.id)).resolves.toBeNull()
  await expect(pendingStore.get(approval.graph.root.id)).resolves.toBeNull()
  await expect(pendingStore.getReviewGraph(approval.graph.root.id)).resolves.toBeNull()
  expect(calls.map(call => call[0])).toEqual(['prepare', 'cancel'])
})
