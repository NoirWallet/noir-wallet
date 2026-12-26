import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import { parseNearDAppTransaction } from '../../../../src/background/dapp/near/near-dapp-codecs.ts'
import { NEAR_NETWORKS } from '../../../../src/config/networks.ts'
import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES,
  parseNearAnyPublicKey
} from '../../../../src/core/chains/near/keys/public-key.ts'
import { NativeTransferProviderError } from '../../../../src/core/dapp/native-transfer-provider.ts'
import { KeyringError } from '../../../../src/core/keyring/protocol/errors.ts'
import { parseSigningCommandId } from '../../../../src/core/keyring/ports/signing.ts'
import {
  estimateNearAccessKeyFee,
  NearAccessKeyExecutor,
  NEAR_FULL_ACCESS_KEY_STORAGE_DEPOSIT_YOCTO,
  quoteNearAccessKeyFee,
  type NearAccessKeyExecutionInput,
  type NearAccessKeyFeeConfig,
  type NearAccessKeyListSnapshot,
  type NearAccessKeyRpc,
  type NearAccessKeySigner,
  type NearAccessKeyTransaction,
  type NearTransactionStatus
} from '../../../../src/infrastructure/chains/near/index.ts'
import {
  createNearRpcClient,
  NearRpcError
} from '../../../../src/infrastructure/chains/near/near-rpc-client.ts'
import { adaptNearPreparedSigning } from '../../../../src/infrastructure/keyring/multichain/signing-adapter-near.ts'

const CHAIN_ID = 'near:testnet' as const
const ACCOUNT = 'alice.near'
const OTHER_ACCOUNT = 'bob.near'
const BLOCK_HASH = '11111111111111111111111111111111'
const TRANSACTION_HASH = BLOCK_HASH
const STORAGE = 820_000_000_000_000_000_000n
const ONE_NEAR = 1_000_000_000_000_000_000_000_000n
const ML_DSA_EXTRA_GAS = 100_000_000_000n

const ED25519_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(7))}`
const OTHER_ED25519_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(8))}`
const DELETED_ED25519_KEY = `ed25519:${base58.encode(new Uint8Array(32).fill(6))}`
const ML_DSA_BYTES = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9)
const ML_DSA_KEY = `ml-dsa-65:${base58.encode(ML_DSA_BYTES)}`
const ML_DSA_HASH = mlDsa65PublicKeyHash(ML_DSA_BYTES)

const FEE_CONFIG: NearAccessKeyFeeConfig = Object.freeze({
  chainId: 'testnet',
  minGasPurchasePriceRaw: '100',
  actionReceiptCreation: Object.freeze({
    executionGas: '10',
    sendSirGas: '20',
    sendNotSirGas: '30'
  }),
  addFullAccessKey: Object.freeze({
    executionGas: '40',
    sendSirGas: '50',
    sendNotSirGas: '60'
  }),
  deleteKey: Object.freeze({
    executionGas: '7',
    sendSirGas: '8',
    sendNotSirGas: '9'
  })
})

function deferred() {
  let resolve = () => undefined
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function accountSnapshot(amountRaw: string) {
  return Object.freeze({
    accountId: ACCOUNT,
    amountRaw,
    lockedRaw: '0',
    storageUsage: 1,
    codeHash: BLOCK_HASH,
    blockHash: BLOCK_HASH,
    blockHeight: 1
  })
}

function accessKeySnapshot(publicKey: string, nonce: string) {
  return Object.freeze({
    accountId: ACCOUNT,
    publicKey,
    nonce,
    permission: Object.freeze({ kind: 'full-access' as const }),
    blockHash: BLOCK_HASH,
    blockHeight: 1
  })
}

function listedKey(publicKey: string): NearAccessKeyListSnapshot['keys'][number] {
  return Object.freeze({
    publicKey,
    nonce: '0',
    permission: Object.freeze({ kind: 'full-access' as const })
  })
}

function chainKey(publicKey: string): string {
  const parsed = parseNearAnyPublicKey(publicKey)
  return parsed.scheme === 'ml-dsa-65' ? parsed.publicKeyHash : publicKey
}

interface WorldOptions {
  readonly amountRaw?: string
  readonly nonce?: string
  readonly status?: NearTransactionStatus
  readonly keys?: readonly NearAccessKeyListSnapshot['keys'][number][]
  readonly broadcastError?: Error
  readonly signTransaction?: NearAccessKeySigner['signTransaction']
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

function world(options: WorldOptions = {}) {
  const calls: string[] = []
  const transactions: Array<{
    readonly scheme: string
    readonly signingPublicKey: string
    readonly transaction: NearAccessKeyTransaction
  }> = []
  const messageRequests: Array<{
    readonly scheme: string
    readonly accountIndex: number
    readonly signingPublicKey: string
    readonly request: {
      readonly message: string
      readonly recipient: string
      readonly nonce: readonly number[]
      readonly callbackUrl: null
      readonly state: null
    }
  }> = []
  const verifications: Array<{
    readonly publicKey: string
    readonly message: string
    readonly nonce: readonly number[]
    readonly signature: string
  }> = []
  const statusRequests: Array<{ readonly transactionHash: string; readonly signerId: string }> = []
  let listedKeys = options.keys

  const rpc: NearAccessKeyRpc = {
    getAccount: async () => {
      calls.push('account')
      return accountSnapshot(options.amountRaw ?? ONE_NEAR.toString())
    },
    getGasPrice: async () => {
      calls.push('gas-price')
      return '100'
    },
    getAccessKeyFeeConfig: async () => {
      calls.push('fee-config')
      return FEE_CONFIG
    },
    getAccessKey: async (_accountId, publicKey) => {
      calls.push('access-key')
      return accessKeySnapshot(publicKey, options.nonce ?? '41')
    },
    listAccessKeys: async accountId => {
      calls.push('list')
      const action = transactions.at(-1)?.transaction.actions[0]
      const keys =
        listedKeys ?? (action?.type === 'addKey' ? [listedKey(chainKey(action.publicKey))] : [])
      return Object.freeze({
        accountId,
        blockHash: BLOCK_HASH,
        blockHeight: 2,
        keys
      })
    },
    broadcastSignedTransaction: async () => {
      calls.push('broadcast')
      if (options.broadcastError) throw options.broadcastError
      return TRANSACTION_HASH
    },
    getTransactionStatus: async (transactionHash, signerId) => {
      calls.push('status')
      statusRequests.push({ transactionHash, signerId })
      return options.status ?? { status: 'final' }
    }
  }
  const signer: NearAccessKeySigner = {
    signTransaction: async request => {
      calls.push('sign-transaction')
      transactions.push({
        scheme: request.scheme,
        signingPublicKey: request.signingPublicKey,
        transaction: request.transaction
      })
      if (options.signTransaction) return options.signTransaction(request)
      return { transactionBase64: 'AQ==', transactionHash: TRANSACTION_HASH }
    },
    signMessage: async request => {
      calls.push('sign-message')
      messageRequests.push({
        scheme: request.scheme,
        accountIndex: request.accountIndex,
        signingPublicKey: request.signingPublicKey,
        request: request.request
      })
      return { signatureBase64: 'c2ln', publicKey: request.signingPublicKey }
    }
  }
  const verifier = {
    verifyNearMessage: async (request: {
      readonly publicKey: string
      readonly message: string
      readonly nonce: readonly number[]
      readonly signature: string
    }) => {
      calls.push('verify')
      verifications.push(request)
      return { signatureValid: true }
    }
  }
  const sleeps: number[] = []
  const executor = new NearAccessKeyExecutor({
    rpc,
    signer,
    verifier,
    now: options.now,
    sleep: async ms => {
      sleeps.push(ms)
      if (options.sleep) await options.sleep(ms)
    },
    randomNonce: () => new Uint8Array(32).fill(7)
  })
  return {
    executor,
    calls,
    transactions,
    messageRequests,
    verifications,
    statusRequests,
    sleeps,
    setListedKeys(keys: readonly NearAccessKeyListSnapshot['keys'][number][]) {
      listedKeys = keys
    }
  }
}

function addInput(
  signingPublicKey: string,
  targetPublicKey: string,
  nearAccountId = ACCOUNT
): NearAccessKeyExecutionInput {
  return {
    chainId: CHAIN_ID,
    nearAccountId,
    keyDomainId: 'key-domain:wallet',
    signing: { accountIndex: 2, publicKey: signingPublicKey },
    operation: 'add',
    target: { publicKey: targetPublicKey, accountIndex: 5 }
  }
}

function deleteInput(
  signingPublicKey: string,
  targetPublicKey: string,
  nearAccountId = ACCOUNT
): NearAccessKeyExecutionInput {
  return {
    chainId: CHAIN_ID,
    nearAccountId,
    keyDomainId: 'key-domain:wallet',
    signing: { accountIndex: 2, publicKey: signingPublicKey },
    operation: 'delete',
    targetPublicKey
  }
}

describe('NEAR access key fees', () => {
  it('prices add and delete gas separately from the storage deposit', () => {
    const add = quoteNearAccessKeyFee({
      operation: 'add',
      signingPublicKey: ED25519_KEY,
      gasPriceRaw: '100',
      config: FEE_CONFIG
    })
    const addGas = 20n + 50n + 10n + 40n
    assert.equal(typeof add.networkFeeYocto, 'bigint')
    assert.equal(add.networkFeeYocto, addGas * 100n)
    assert.equal(add.storageDepositYocto, STORAGE)
    assert.equal(add.storageDepositYocto, NEAR_FULL_ACCESS_KEY_STORAGE_DEPOSIT_YOCTO)
    assert.equal(add.requiredYocto, add.networkFeeYocto + STORAGE)

    const mlDsa = quoteNearAccessKeyFee({
      operation: 'add',
      signingPublicKey: ML_DSA_KEY,
      gasPriceRaw: '100',
      config: FEE_CONFIG
    })
    assert.equal(mlDsa.networkFeeYocto - add.networkFeeYocto, ML_DSA_EXTRA_GAS * 100n)
    assert.equal(mlDsa.storageDepositYocto, STORAGE)
    assert.equal(mlDsa.requiredYocto, mlDsa.networkFeeYocto + STORAGE)

    const prepaid = quoteNearAccessKeyFee({
      operation: 'add',
      signingPublicKey: ED25519_KEY,
      gasPriceRaw: '100',
      config: { ...FEE_CONFIG, minGasPurchasePriceRaw: '1000' }
    })
    assert.equal(prepaid.networkFeeYocto, addGas * 100n)
    assert.equal(prepaid.requiredYocto, addGas * 1000n + STORAGE)

    const deleted = quoteNearAccessKeyFee({
      operation: 'delete',
      signingPublicKey: ED25519_KEY,
      gasPriceRaw: '100',
      config: FEE_CONFIG
    })
    const deleteGas = 20n + 8n + 10n + 7n
    assert.equal(deleted.networkFeeYocto, deleteGas * 100n)
    assert.equal(deleted.storageDepositYocto, 0n)
    assert.equal(deleted.requiredYocto, deleteGas * 100n)
  })

  it('reports whether the liquid balance covers gas plus the add deposit', async () => {
    const quote = quoteNearAccessKeyFee({
      operation: 'add',
      signingPublicKey: ED25519_KEY,
      gasPriceRaw: '100',
      config: FEE_CONFIG
    })
    const rpc = {
      getAccount: async () => accountSnapshot(quote.requiredYocto.toString()),
      getGasPrice: async () => '100',
      getAccessKeyFeeConfig: async () => FEE_CONFIG
    }
    assert.deepEqual(
      await estimateNearAccessKeyFee({
        rpc,
        nearAccountId: ACCOUNT,
        operation: 'add',
        signingPublicKey: ED25519_KEY
      }),
      {
        status: 'quoted',
        networkFeeYocto: quote.networkFeeYocto,
        storageDepositYocto: quote.storageDepositYocto,
        requiredYocto: quote.requiredYocto,
        balanceCoversRequired: true
      }
    )
    assert.deepEqual(
      await estimateNearAccessKeyFee({
        rpc: {
          ...rpc,
          getAccount: async () => accountSnapshot((quote.requiredYocto - 1n).toString())
        },
        nearAccountId: ACCOUNT,
        operation: 'add',
        signingPublicKey: ED25519_KEY
      }),
      {
        status: 'quoted',
        networkFeeYocto: quote.networkFeeYocto,
        storageDepositYocto: quote.storageDepositYocto,
        requiredYocto: quote.requiredYocto,
        balanceCoversRequired: false
      }
    )
    assert.deepEqual(
      await estimateNearAccessKeyFee({
        rpc: { ...rpc, getAccount: async () => null },
        nearAccountId: ACCOUNT,
        operation: 'add',
        signingPublicKey: ED25519_KEY
      }),
      { status: 'unavailable', code: 'account-not-found' }
    )
    assert.deepEqual(
      await estimateNearAccessKeyFee({
        rpc,
        nearAccountId: ACCOUNT,
        operation: 'add',
        signingPublicKey: 'not-a-key'
      }),
      { status: 'unavailable', code: 'invalid-public-key' }
    )
    const leaked = await estimateNearAccessKeyFee({
      rpc: {
        ...rpc,
        getGasPrice: async () => {
          throw new Error('alice.near balance 999')
        }
      },
      nearAccountId: ACCOUNT,
      operation: 'add',
      signingPublicKey: ED25519_KEY
    })
    assert.deepEqual(leaked, { status: 'unavailable', code: 'rpc-failed' })
    assert.equal(JSON.stringify(leaked).includes('alice.near'), false)
    assert.equal(JSON.stringify(leaked).includes('999'), false)
  })

  it('reads delete_key cost from the protocol config', async () => {
    const state = rpcHarness(protocolConfig())
    assert.deepEqual(await state.client.getAccessKeyFeeConfig(), {
      chainId: 'testnet',
      minGasPurchasePriceRaw: '100',
      actionReceiptCreation: { executionGas: '10', sendNotSirGas: '30', sendSirGas: '20' },
      addFullAccessKey: { executionGas: '40', sendNotSirGas: '60', sendSirGas: '50' },
      deleteKey: { executionGas: '7', sendNotSirGas: '9', sendSirGas: '8' }
    })
    assert.equal(state.calls[0].method, 'EXPERIMENTAL_protocol_config')

    const missing = rpcHarness(protocolConfig('testnet', false))
    await assert.rejects(
      () => missing.client.getAccessKeyFeeConfig(),
      error => error instanceof NearRpcError && error.code === 'invalid-response'
    )
    const mismatch = rpcHarness(protocolConfig('mainnet'))
    await assert.rejects(
      () => mismatch.client.getAccessKeyFeeConfig(),
      error => error instanceof NearRpcError && error.code === 'chain-mismatch'
    )
  })
})

describe('NEAR access key execution', () => {
  it('signs an ML-DSA AddKey with an ed25519 primary and checks the new key', async () => {
    const state = world({ keys: [listedKey(ML_DSA_HASH)] })
    const result = await state.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY))

    assert.deepEqual(result, { status: 'confirmed', transactionHash: TRANSACTION_HASH })
    assert.equal(ML_DSA_HASH.startsWith('ml-dsa-65-hash:'), true)
    assert.notEqual(ML_DSA_HASH, ML_DSA_KEY)
    const signed = state.transactions[0]
    assert.equal(signed?.scheme, 'ed25519')
    assert.equal(signed?.signingPublicKey, ED25519_KEY)
    const transaction = signed?.transaction
    assert.equal(transaction?.signerId, ACCOUNT)
    assert.equal(transaction?.receiverId, ACCOUNT)
    assert.equal(transaction?.nonce, '42')
    assert.equal(transaction?.blockHash, BLOCK_HASH)
    assert.equal(transaction?.accountIndex, 2)
    assert.deepEqual(transaction?.actions, [
      {
        type: 'addKey',
        publicKey: ML_DSA_KEY,
        nonce: '0',
        permission: { type: 'fullAccess' }
      }
    ])
    assert.equal(state.messageRequests[0]?.scheme, 'ml-dsa-65')
    assert.equal(state.messageRequests[0]?.accountIndex, 5)
    assert.equal(state.messageRequests[0]?.signingPublicKey, ML_DSA_KEY)
    assert.equal(state.messageRequests[0]?.request.message, 'Confirm this NEAR full access key')
    assert.equal(state.messageRequests[0]?.request.recipient, 'noir-wallet')
    assert.deepEqual(
      state.messageRequests[0]?.request.nonce,
      Array.from(new Uint8Array(32).fill(7))
    )
    assert.equal(state.messageRequests[0]?.request.callbackUrl, null)
    assert.equal(state.verifications[0]?.publicKey, ML_DSA_KEY)
    assert.equal(state.verifications[0]?.signature, 'c2ln')
    assert.deepEqual(state.statusRequests, [
      { transactionHash: TRANSACTION_HASH, signerId: ACCOUNT }
    ])
    assert.equal(state.sleeps.length, 0)
    assert.deepEqual(state.calls.slice(0, 4).sort(), [
      'access-key',
      'account',
      'fee-config',
      'gas-price'
    ])
    assert.deepEqual(state.calls.slice(4), [
      'sign-transaction',
      'broadcast',
      'status',
      'list',
      'sign-message',
      'verify'
    ])
  })

  it('signs a DeleteKey with an ML-DSA primary', async () => {
    const state = world({
      nonce: '7',
      keys: [listedKey(OTHER_ED25519_KEY)]
    })
    const result = await state.executor.execute(deleteInput(ML_DSA_KEY, DELETED_ED25519_KEY))

    assert.deepEqual(result, { status: 'confirmed', transactionHash: TRANSACTION_HASH })
    assert.equal(state.transactions[0]?.scheme, 'ml-dsa-65')
    assert.equal(state.transactions[0]?.signingPublicKey, ML_DSA_KEY)
    assert.equal(state.transactions[0]?.transaction.nonce, '8')
    assert.equal(
      state.transactions[0]?.transaction.receiverId,
      state.transactions[0]?.transaction.signerId
    )
    assert.deepEqual(state.transactions[0]?.transaction.actions, [
      { type: 'deleteKey', publicKey: DELETED_ED25519_KEY }
    ])
    assert.equal(state.messageRequests.length, 0)
    assert.equal(state.verifications.length, 0)
    assert.equal(state.calls.includes('sign-message'), false)
  })

  it('returns a failed result when broadcast fails or confirmation exceeds 90 seconds', async () => {
    const leaked = 'alice.near balance 999'
    const broadcast = world({
      broadcastError: new NearRpcError('rpc-error', leaked)
    })
    const broadcastResult = await broadcast.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY))
    assert.deepEqual(broadcastResult, { status: 'failed', code: 'broadcast-failed' })
    assert.equal(JSON.stringify(broadcastResult).includes('alice.near'), false)
    assert.equal(JSON.stringify(broadcastResult).includes('999'), false)
    assert.equal(broadcast.calls.includes('status'), false)
    assert.equal(broadcast.calls.includes('list'), false)

    let time = 0
    const timedOut = world({
      status: { status: 'confirming' },
      now: () => time,
      sleep: async ms => {
        time += ms
      }
    })
    const timeoutResult = await timedOut.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY))
    assert.deepEqual(timeoutResult, { status: 'failed', code: 'confirmation-timeout' })
    assert.equal(time, 90_000)
    assert.equal(timedOut.calls.filter(call => call === 'broadcast').length, 1)
    assert.equal(timedOut.calls.includes('list'), false)
    assert.equal(timedOut.calls.includes('sign-message'), false)
    assert.equal(timedOut.statusRequests.length > 1, true)
  })

  it('classifies a retryable sign failure as rpc-failed and keeps other sign throws as signing-failed', async () => {
    const rpcSign = world({
      signTransaction: async () => {
        throw new NearRpcError('rate-limited', 'NEAR RPC is rate limited')
      }
    })
    assert.deepEqual(await rpcSign.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY)), {
      status: 'failed',
      code: 'rpc-failed'
    })
    assert.equal(rpcSign.calls.includes('broadcast'), false)

    const workerSign = world({
      signTransaction: async () => {
        throw new KeyringError('WORKER_UNAVAILABLE')
      }
    })
    assert.deepEqual(await workerSign.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY)), {
      status: 'failed',
      code: 'rpc-failed'
    })
    assert.equal(workerSign.calls.includes('broadcast'), false)

    const genericSign = world({
      signTransaction: async () => {
        throw new Error('wasm-prepare-failed')
      }
    })
    assert.deepEqual(await genericSign.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY)), {
      status: 'failed',
      code: 'signing-failed'
    })
    assert.equal(genericSign.calls.includes('broadcast'), false)
  })

  it('runs two operations for one account one after another', async () => {
    const gate = deferred()
    const entered = deferred()
    let signed = 0
    const state = world({
      signTransaction: async () => {
        signed += 1
        if (signed === 1) {
          entered.resolve()
          await gate.promise
        }
        return { transactionBase64: 'AQ==', transactionHash: TRANSACTION_HASH }
      }
    })
    const first = state.executor.execute(addInput(ED25519_KEY, OTHER_ED25519_KEY))
    const second = state.executor.execute(deleteInput(ED25519_KEY, DELETED_ED25519_KEY))
    await entered.promise
    await Promise.resolve()
    assert.equal(signed, 1)
    gate.resolve()
    const results = await Promise.all([first, second])
    assert.deepEqual(results, [
      { status: 'confirmed', transactionHash: TRANSACTION_HASH },
      { status: 'confirmed', transactionHash: TRANSACTION_HASH }
    ])
    assert.equal(signed, 2)
    const firstSign = state.calls.indexOf('sign-transaction')
    const verified = state.calls.indexOf('verify')
    const secondSign = state.calls.indexOf('sign-transaction', firstSign + 1)
    assert.equal(verified > firstSign && secondSign > verified, true)
  })

  it('lets different accounts run together', async () => {
    const gate = deferred()
    const both = deferred()
    let active = 0
    const state = world({
      signTransaction: async () => {
        active += 1
        if (active === 2) both.resolve()
        await gate.promise
        active -= 1
        return { transactionBase64: 'AQ==', transactionHash: TRANSACTION_HASH }
      }
    })
    const pending = Promise.all([
      state.executor.execute(addInput(ED25519_KEY, OTHER_ED25519_KEY, ACCOUNT)),
      state.executor.execute(addInput(ED25519_KEY, OTHER_ED25519_KEY, OTHER_ACCOUNT))
    ])
    await Promise.race([
      both.promise,
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('account queues did not overlap')), 1_000)
      })
    ])
    assert.equal(active, 2)
    gate.resolve()
    const results = await pending
    assert.deepEqual(results, [
      { status: 'confirmed', transactionHash: TRANSACTION_HASH },
      { status: 'confirmed', transactionHash: TRANSACTION_HASH }
    ])
  })

  it('rejects a hash-only target before any RPC or signing call', async () => {
    const state = world()
    const added = await state.executor.execute(addInput(ED25519_KEY, ML_DSA_HASH))
    const deleted = await state.executor.execute(deleteInput(ED25519_KEY, ML_DSA_HASH))
    assert.deepEqual(added, { status: 'failed', code: 'hash-only-public-key' })
    assert.deepEqual(deleted, { status: 'failed', code: 'hash-only-public-key' })
    assert.deepEqual(state.calls, [])
  })

  it('rejects the send when the account cannot hold gas plus the add deposit', async () => {
    const state = world({ amountRaw: '1' })
    const result = await state.executor.execute(addInput(ED25519_KEY, ML_DSA_KEY))
    assert.deepEqual(result, { status: 'failed', code: 'insufficient-balance' })
    assert.equal(state.calls.includes('sign-transaction'), false)
    assert.equal(state.calls.includes('broadcast'), false)
  })
})

describe('NEAR access key request boundaries', () => {
  it('rejects an AddKey action from a dApp', () => {
    const legacy = [
      {
        receiverId: ACCOUNT,
        actions: [
          {
            type: 'AddKey',
            publicKey: ED25519_KEY,
            permission: 'FullAccess'
          }
        ]
      }
    ]
    const modern = [
      {
        receiverId: ACCOUNT,
        actions: [{ enum: 'addKey', addKey: { publicKey: ED25519_KEY } }]
      }
    ]
    assert.throws(
      () => parseNearDAppTransaction(legacy),
      error => error instanceof NativeTransferProviderError && error.code === -32602
    )
    assert.throws(
      () => parseNearDAppTransaction(modern),
      error => error instanceof NativeTransferProviderError && error.code === -32602
    )
  })

  it('allows an internal key change only when the receiver is the signer', async () => {
    const self = await adaptNearPreparedSigning(
      preparedNear('alice.near', 'alice.near', addAction(OTHER_ED25519_KEY)),
      nearPayload('alice.near', 'alice.near', addAction(OTHER_ED25519_KEY)),
      parseSigningCommandId('signing-command:near-key'),
      Date.now() + 60_000,
      false
    )
    assert.equal(summaryActionKind(self), 'add-key')
    assert.equal(summaryField(self, 'signerId'), 'alice.near')
    assert.equal(summaryField(self, 'receiverId'), 'alice.near')

    const deleted = await adaptNearPreparedSigning(
      preparedNear('alice.near', 'alice.near', deleteAction(OTHER_ED25519_KEY)),
      nearPayload('alice.near', 'alice.near', deleteAction(OTHER_ED25519_KEY)),
      parseSigningCommandId('signing-command:near-key'),
      Date.now() + 60_000,
      false
    )
    assert.equal(summaryActionKind(deleted), 'delete-key')

    const mlDsaSelf = await adaptNearPreparedSigning(
      preparedMlDsa('alice.near', 'alice.near', addAction(ML_DSA_KEY)),
      mlDsaPayload('alice.near', 'alice.near', addAction(ML_DSA_KEY)),
      parseSigningCommandId('signing-command:near-key'),
      Date.now() + 60_000,
      false
    )
    assert.equal(summaryActionKind(mlDsaSelf), 'add-key')

    await assert.rejects(
      () =>
        adaptNearPreparedSigning(
          preparedNear('alice.near', 'contract.near', addAction(OTHER_ED25519_KEY)),
          nearPayload('alice.near', 'contract.near', addAction(OTHER_ED25519_KEY)),
          parseSigningCommandId('signing-command:near-key'),
          Date.now() + 60_000,
          false
        ),
      /receiver account/
    )
    await assert.rejects(
      () =>
        adaptNearPreparedSigning(
          preparedMlDsa('alice.near', 'contract.near', deleteAction(OTHER_ED25519_KEY)),
          mlDsaPayload('alice.near', 'contract.near', deleteAction(OTHER_ED25519_KEY)),
          parseSigningCommandId('signing-command:near-key'),
          Date.now() + 60_000,
          false
        ),
      /receiver account/
    )

    const transfer = await adaptNearPreparedSigning(
      preparedNear('alice.near', 'contract.near', [{ type: 'transfer', depositYocto: '1' }]),
      nearPayload('alice.near', 'contract.near', [{ type: 'transfer', depositYocto: '1' }]),
      parseSigningCommandId('signing-command:near-key'),
      Date.now() + 60_000,
      false
    )
    assert.equal(summaryActionKind(transfer), 'transfer')
  })
})

function summaryActionKind(adapted: Awaited<ReturnType<typeof adaptNearPreparedSigning>>): string {
  const action = adapted.prepared.summary.fields.actions?.[0]
  if (!action || typeof action !== 'object' || !('kind' in action)) {
    throw new Error('NEAR summary action is missing')
  }
  return String(action.kind)
}

function summaryField(
  adapted: Awaited<ReturnType<typeof adaptNearPreparedSigning>>,
  name: 'signerId' | 'receiverId'
): unknown {
  const fields = adapted.prepared.summary.fields
  return name in fields ? fields[name] : undefined
}

const SIGNER_ADDRESS = '11'.repeat(32)
const SIGNER_ACCOUNT = Object.freeze({
  accountId: `${CHAIN_ID}:${SIGNER_ADDRESS}`,
  address: SIGNER_ADDRESS,
  derivationPath: "m/44'/397'/0'",
  publicKey: ED25519_KEY,
  curve: 'ed25519',
  addressScheme: 'near',
  derivationScheme: 'slip10'
})

function addAction(publicKey: string) {
  return [
    {
      type: 'addKey',
      publicKey,
      nonce: '0',
      permission: { type: 'fullAccess' }
    }
  ]
}

function deleteAction(publicKey: string) {
  return [{ type: 'deleteKey', publicKey }]
}

function nearPayload(
  signerId: string,
  receiverId: string,
  actions: readonly Record<string, unknown>[]
) {
  return {
    kind: 'near-transaction' as const,
    chainId: CHAIN_ID,
    accountIndex: 0,
    transaction: {
      chainId: CHAIN_ID,
      accountIndex: 0,
      signerId,
      receiverId,
      nonce: '1',
      blockHash: BLOCK_HASH,
      actions
    }
  }
}

function preparedNear(
  signerId: string,
  receiverId: string,
  actions: readonly Record<string, unknown>[]
) {
  return {
    requestId: 1,
    transactionHash: BLOCK_HASH,
    account: SIGNER_ACCOUNT,
    summary: {
      chainId: CHAIN_ID,
      signerId,
      receiverId,
      signingPublicKey: ED25519_KEY,
      signingImplicitAccountId: SIGNER_ADDRESS,
      accountKeyBinding: 'implicit',
      nonce: '1',
      blockHash: BLOCK_HASH,
      transactionHash: BLOCK_HASH,
      totalDepositYocto: actions[0]?.type === 'transfer' ? '1' : '0',
      actions
    }
  }
}

function mlDsaPayload(
  signerId: string,
  receiverId: string,
  actions: readonly Record<string, unknown>[]
) {
  return {
    ...nearPayload(signerId, receiverId, actions),
    scheme: 'ml-dsa-65' as const,
    signingPublicKey: ML_DSA_KEY
  }
}

function preparedMlDsa(
  signerId: string,
  receiverId: string,
  actions: readonly Record<string, unknown>[]
) {
  return {
    requestId: 1,
    transactionHash: BLOCK_HASH,
    account: {
      chainId: CHAIN_ID,
      publicKey: ML_DSA_KEY,
      publicKeyHash: ML_DSA_HASH,
      scheme: 'ml-dsa-65'
    },
    summary: {
      chainId: CHAIN_ID,
      signerId,
      receiverId,
      signingPublicKey: ML_DSA_KEY,
      accountKeyBinding: 'requires_rpc_validation',
      nonce: '1',
      blockHash: BLOCK_HASH,
      transactionHash: BLOCK_HASH,
      totalDepositYocto: '0',
      actions
    }
  }
}

function protocolConfig(chainId = 'testnet', includeDelete = true) {
  const actionCreation = {
    create_account_cost: gasCost(1, 2, 3),
    transfer_cost: gasCost(4, 5, 6),
    add_key_cost: {
      full_access_cost: gasCost(40, 60, 50),
      function_call_cost: gasCost(1, 1, 1)
    },
    function_call_cost: gasCost(1, 1, 1),
    function_call_cost_per_byte: gasCost(1, 1, 1),
    ...(includeDelete ? { delete_key_cost: gasCost(7, 9, 8) } : {})
  }
  return {
    chain_id: chainId,
    runtime_config: {
      min_gas_purchase_price: '100',
      account_creation_charge: '1',
      storage_amount_per_byte: '1',
      transaction_costs: {
        action_receipt_creation_config: gasCost(10, 30, 20),
        action_creation_config: actionCreation
      }
    }
  }
}

function gasCost(execution: number, sendNotSir: number, sendSir: number) {
  return { execution, send_not_sir: sendNotSir, send_sir: sendSir }
}

function rpcHarness(result: unknown) {
  const calls: Array<{ method: string }> = []
  const client = createNearRpcClient(
    { chainId: NEAR_NETWORKS.testnet.chainId, rpcUrl: 'https://near.example' },
    async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { id: string; method: string }
      calls.push({ method: body.method })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  )
  return { client, calls }
}
