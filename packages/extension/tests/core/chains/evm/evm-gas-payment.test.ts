import { test } from 'node:test'
import { expect } from '@playwright/test'
import { decodeFunctionData, encodeFunctionData, type Address, type Hex } from 'viem'
import { hashAuthorization } from 'viem/utils'
import { getUserOperationHash, toPackedUserOperation } from 'viem/account-abstraction'

import {
  EVM_GAS_PAYMENT_PROTOCOL,
  listEvmGasPaymentTokens
} from '../../../../src/config/evm-gas-payment.ts'
import { parseAccountId } from '../../../../src/core/accounts/domain/account.ts'
import {
  createAssetId,
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseAssetId,
  parseChainId
} from '../../../../src/core/chains/registry/index.ts'
import { parseKeyDomainId } from '../../../../src/core/keyring/domain/key-domain.ts'
import {
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionSegmentId
} from '../../../../src/core/transactions/domain/index.ts'
import { createEvmTransferGraph } from '../../../../src/infrastructure/chains/evm/evm-transaction-graph.ts'
import { assertPersistableTransactionGraph } from '../../../../src/infrastructure/persistence/repositories/transaction-repository-support.ts'
import {
  assertTokenDecimals,
  maxTokenCost,
  maxUserOperationGas
} from '../../../../src/infrastructure/chains/evm/gas-payment/cost.ts'
import { assessSponsoredDelegation } from '../../../../src/infrastructure/chains/evm/gas-payment/delegation.ts'
import {
  EvmGasPaymentError,
  GasWorkerError
} from '../../../../src/infrastructure/chains/evm/gas-payment/errors.ts'
import { EvmGasWorkerClient } from '../../../../src/infrastructure/chains/evm/gas-payment/gas-worker-client.ts'
import { createSponsoredGasWorker } from '../../../../src/infrastructure/chains/evm/gas-payment/worker-api.ts'
import {
  checkErc20PaymasterData,
  encodeErc20PaymasterData,
  parseErc20PaymasterData
} from '../../../../src/infrastructure/chains/evm/gas-payment/paymaster-data.ts'
import { parseDelegationCode } from '../../../../src/infrastructure/chains/evm/gas-payment/protocol.ts'
import { MemorySponsoredReviewStore } from '../../../../src/infrastructure/chains/evm/gas-payment/review-store.ts'
import {
  SponsoredTransferOrchestrator,
  type SponsoredAccount,
  type SponsoredChainReader
} from '../../../../src/infrastructure/chains/evm/gas-payment/sponsored-transfer-orchestrator.ts'
import { interpretSponsoredUserOperation } from '../../../../src/infrastructure/chains/evm/gas-payment/user-operation-status.ts'
import {
  buildSponsoredCalls,
  buildSponsoredUserOperation,
  encodeSponsoredCallData,
  recoverSponsoredAuthorizationAddress,
  sponsoredUserOperationHash,
  sponsoredUserOperationTypedDataJson
} from '../../../../src/infrastructure/chains/evm/gas-payment/user-operation.ts'
import { InMemoryTransactionRepository } from '../../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'
import {
  isTrustedRuntimeMessageSender,
  parseTrustedExtensionRuntimeMessage
} from '../../../../src/lib/runtime-message-security.ts'

const CHAIN_ID = 'eip155:84532'
const NUMERIC_CHAIN_ID = 84532
const SENDER = `0x${'11'.repeat(20)}` as Address
const RECIPIENT = `0x${'22'.repeat(20)}` as Address
const TREASURY = `0x${'33'.repeat(20)}` as Address
const OTHER_DELEGATE = `0x${'44'.repeat(20)}` as Address
const RATE = 10n ** 18n
const GAS = {
  preVerificationGas: 1n,
  verificationGasLimit: 1n,
  callGasLimit: 10n,
  paymasterVerificationGasLimit: 1n,
  paymasterPostOpGasLimit: 1n
}
const PAYMASTER = EVM_GAS_PAYMENT_PROTOCOL.paymaster
const DELEGATE = EVM_GAS_PAYMENT_PROTOCOL.delegate
const ENTRY_POINT = EVM_GAS_PAYMENT_PROTOCOL.entryPoint
const USDC = listEvmGasPaymentTokens('testnet', CHAIN_ID)[0]

const executeBatchAbi = [
  {
    name: 'executeBatch',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'data', type: 'bytes' }
        ]
      }
    ],
    outputs: []
  }
] as const

const erc20Abi = [
  {
    name: 'approve',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  },
  {
    name: 'transfer',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  }
] as const

const getUserOpHashAbi = [
  {
    name: 'getUserOpHash',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      {
        name: 'userOp',
        type: 'tuple',
        components: [
          { name: 'sender', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'initCode', type: 'bytes' },
          { name: 'callData', type: 'bytes' },
          { name: 'accountGasLimits', type: 'bytes32' },
          { name: 'preVerificationGas', type: 'uint256' },
          { name: 'gasFees', type: 'bytes32' },
          { name: 'paymasterAndData', type: 'bytes' },
          { name: 'signature', type: 'bytes' }
        ]
      }
    ],
    outputs: [{ name: '', type: 'bytes32' }]
  }
] as const

function word(value: bigint): string {
  return `0x${value.toString(16).padStart(64, '0')}`
}

function decodeBatch(data: Hex) {
  const decoded = decodeFunctionData({ abi: executeBatchAbi, data })
  const calls = decoded.args[0]
  return calls.map(call => ({
    target: call.target.toLowerCase(),
    value: call.value,
    data: call.data.toLowerCase() as Hex
  }))
}

function decodeApprove(data: Hex) {
  const decoded = decodeFunctionData({ abi: erc20Abi, data })
  if (decoded.functionName !== 'approve') throw new Error('Expected approve')
  return { spender: decoded.args[0].toLowerCase(), amount: decoded.args[1] }
}

function paymasterData(exchangeRate: bigint, validUntil: bigint): Hex {
  return encodeErc20PaymasterData({
    validUntil,
    validAfter: 0n,
    token: USDC.address,
    postOpGas: 0n,
    exchangeRate,
    paymasterValidationGasLimit: 1n,
    treasury: TREASURY,
    signature: `0x${'ab'.repeat(65)}`
  })
}

function workerCall(now: number) {
  return {
    chainId: CHAIN_ID,
    numericChainId: NUMERIC_CHAIN_ID,
    deadlineAt: now + 120_000
  }
}

test('token fee uses ceil of gas, price, and exchange rate', () => {
  const maxGas = maxUserOperationGas(GAS)
  expect(maxGas).toBe(14n)
  expect(maxTokenCost({ maxGas, postOpGas: 0n, maxFeePerGas: 1n, exchangeRate: RATE })).toBe(14n)
  expect(
    maxTokenCost({ maxGas: 1n, postOpGas: 0n, maxFeePerGas: 3n, exchangeRate: RATE + 1n })
  ).toBe(4n)
  expect(() =>
    maxTokenCost({ maxGas: -1n, postOpGas: 0n, maxFeePerGas: 1n, exchangeRate: RATE })
  ).toThrow()
  expect(() => assertTokenDecimals(6, 18)).toThrow()
  assertTokenDecimals(6, 6)
})

test('call data skips a sufficient allowance and resets before an exact approval', () => {
  const transfer = {
    kind: 'erc20' as const,
    recipient: RECIPIENT,
    amount: 5n,
    token: USDC.address
  }
  const covered = decodeBatch(
    encodeSponsoredCallData(
      buildSponsoredCalls({
        paymaster: PAYMASTER,
        feeToken: USDC.address,
        allowance: 100n,
        feeAmount: 14n,
        approveResetRequired: true,
        forEstimation: false,
        transfer
      })
    )
  )
  expect(covered).toHaveLength(1)
  const transferData = decodeFunctionData({ abi: erc20Abi, data: covered[0].data })
  expect(transferData.functionName).toBe('transfer')

  const reset = decodeBatch(
    encodeSponsoredCallData(
      buildSponsoredCalls({
        paymaster: PAYMASTER,
        feeToken: USDC.address,
        allowance: 4n,
        feeAmount: 14n,
        approveResetRequired: true,
        forEstimation: false,
        transfer
      })
    )
  )
  expect(reset.slice(0, 2).map(call => decodeApprove(call.data).amount)).toEqual([0n, 14n])
  expect(decodeFunctionData({ abi: erc20Abi, data: reset[2].data }).functionName).toBe('transfer')

  const native = decodeBatch(
    encodeSponsoredCallData(
      buildSponsoredCalls({
        paymaster: PAYMASTER,
        feeToken: USDC.address,
        allowance: 0n,
        feeAmount: 14n,
        approveResetRequired: false,
        forEstimation: false,
        transfer: { kind: 'native', recipient: RECIPIENT, amount: 9n }
      })
    )
  )
  expect(decodeApprove(native[0].data).amount).toBe(14n)
  expect(native[1]).toMatchObject({ target: RECIPIENT.toLowerCase(), value: 9n, data: '0x' })
})

test('sponsored user operation hash matches viem and omits the factory on the wire', () => {
  const callData = encodeSponsoredCallData(
    buildSponsoredCalls({
      paymaster: PAYMASTER,
      feeToken: USDC.address,
      allowance: 100n,
      feeAmount: 14n,
      approveResetRequired: false,
      forEstimation: false,
      transfer: { kind: 'native', recipient: RECIPIENT, amount: 1n }
    })
  )
  const built = buildSponsoredUserOperation({
    sender: SENDER,
    nonce: 0n,
    callData,
    gas: GAS,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    paymaster: PAYMASTER,
    paymasterData: '0xabcd',
    authorization: null,
    approveAmount: null
  })
  const expected = getUserOperationHash({
    chainId: NUMERIC_CHAIN_ID,
    entryPointAddress: ENTRY_POINT,
    entryPointVersion: '0.8',
    userOperation: built.forHash
  })
  expect(
    sponsoredUserOperationHash({
      chainId: NUMERIC_CHAIN_ID,
      entryPoint: ENTRY_POINT,
      userOperation: built.forHash
    })
  ).toBe(expected)
  expect(built.forHash.factory).toBeUndefined()
  expect(toPackedUserOperation(built.forHash, { forHash: true }).initCode).toBe('0x')
  expect(built.wire).not.toHaveProperty('factory')
  expect(built.wire).not.toHaveProperty('eip7702Auth')
  const typed = JSON.parse(
    sponsoredUserOperationTypedDataJson({
      chainId: NUMERIC_CHAIN_ID,
      entryPoint: ENTRY_POINT,
      userOperation: built.forHash
    })
  ) as {
    domain: { name: string; version: string; verifyingContract: string }
    message: Record<string, unknown>
  }
  expect(typed.domain).toMatchObject({
    name: 'ERC4337',
    version: '1',
    verifyingContract: ENTRY_POINT
  })
  expect(typed.message.initCode).toBe('0x')
  expect(typed.message).not.toHaveProperty('signature')

  const authorization = {
    chainId: NUMERIC_CHAIN_ID,
    address: DELEGATE,
    nonce: 2,
    yParity: 0 as const,
    r: `0x${'ab'.repeat(32)}` as Hex,
    s: `0x${'cd'.repeat(32)}` as Hex
  }
  const firstDelegation = buildSponsoredUserOperation({
    sender: SENDER,
    nonce: 0n,
    callData,
    gas: GAS,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    paymaster: PAYMASTER,
    paymasterData: '0xabcd',
    authorization,
    approveAmount: null
  })
  expect(firstDelegation.forHash.factory).toBe('0x7702')
  expect(
    toPackedUserOperation(firstDelegation.forHash, { forHash: true }).initCode.toLowerCase()
  ).toBe(DELEGATE.toLowerCase())
  expect(firstDelegation.wire.factory).toBe('0x7702')
  expect(firstDelegation.wire.factoryData).toBe('0x')
  expect(firstDelegation.wire.eip7702Auth).toMatchObject({
    chainId: '0x14a34',
    address: DELEGATE,
    nonce: '0x2',
    yParity: '0x0',
    r: authorization.r,
    s: authorization.s
  })
})

async function entryPointUserOpHash(userOperation: Parameters<typeof toPackedUserOperation>[0]) {
  const data = encodeFunctionData({
    abi: getUserOpHashAbi,
    functionName: 'getUserOpHash',
    args: [toPackedUserOperation(userOperation, { forHash: true })]
  })
  const response = await fetch('https://sepolia.base.org', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: ENTRY_POINT, data }, 'latest']
    }),
    signal: AbortSignal.timeout(8_000)
  })
  return (await response.json()) as { result?: string; error?: { message?: string } }
}

test('Base Sepolia EntryPoint getUserOpHash matches the local hash', async t => {
  const plain = {
    sender: SENDER,
    nonce: 7n,
    callData: '0x',
    callGasLimit: GAS.callGasLimit,
    verificationGasLimit: GAS.verificationGasLimit,
    preVerificationGas: GAS.preVerificationGas,
    maxFeePerGas: 2n,
    maxPriorityFeePerGas: 1n,
    paymaster: PAYMASTER,
    paymasterData: '0x' as Hex,
    paymasterVerificationGasLimit: GAS.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: GAS.paymasterPostOpGasLimit,
    signature: '0x' as Hex
  }
  const local = sponsoredUserOperationHash({
    chainId: NUMERIC_CHAIN_ID,
    entryPoint: ENTRY_POINT,
    userOperation: plain
  })
  let body: { result?: string; error?: { message?: string } }
  try {
    body = await entryPointUserOpHash(plain)
  } catch (error) {
    t.skip(`Base Sepolia RPC is unreachable: ${error instanceof Error ? error.name : 'error'}`)
    return
  }
  if (!body.result || !/^0x[0-9a-fA-F]{64}$/.test(body.result)) {
    t.skip(`Base Sepolia eth_call did not return a hash: ${body.error?.message ?? 'empty'}`)
    return
  }
  expect(body.result.toLowerCase()).toBe(local.toLowerCase())

  const delegated = buildSponsoredUserOperation({
    sender: SENDER,
    nonce: 7n,
    callData: '0x',
    gas: GAS,
    maxFeePerGas: 2n,
    maxPriorityFeePerGas: 1n,
    paymaster: PAYMASTER,
    paymasterData: '0x',
    authorization: null,
    approveAmount: null
  })
  const delegatedLocal = sponsoredUserOperationHash({
    chainId: NUMERIC_CHAIN_ID,
    entryPoint: ENTRY_POINT,
    userOperation: delegated.forHash
  })
  const delegatedCall = await entryPointUserOpHash(delegated.forHash).catch((error: unknown) => {
    t.skip(`Base Sepolia RPC is unreachable: ${error instanceof Error ? error.name : 'error'}`)
    return null
  })
  if (!delegatedCall) return
  if (!delegatedCall.result || !/^0x[0-9a-fA-F]{64}$/.test(delegatedCall.result)) {
    t.skip(
      `Base Sepolia eth_call did not return a hash: ${delegatedCall.error?.message ?? 'empty'}`
    )
    return
  }
  expect(delegatedCall.result.toLowerCase()).toBe(delegatedLocal.toLowerCase())
})

test('delegation designators and pending nonce decide whether sponsorship can start', () => {
  const ours = `0xef0100${DELEGATE.slice(2).toLowerCase()}`
  expect(parseDelegationCode('0x').state).toBe('none')
  expect(parseDelegationCode(ours).state).toBe('ours')
  expect(parseDelegationCode(`0xef0100${OTHER_DELEGATE.slice(2)}`).state).toBe('other')
  expect(parseDelegationCode('0x60806040').state).toBe('contract')
  expect(parseDelegationCode('0xef0100')).toMatchObject({ state: 'contract' })
  expect(() => parseDelegationCode('0xzz')).toThrow()

  expect(
    assessSponsoredDelegation({ state: 'ours', latestNonce: 1n, pendingNonce: 4n })
  ).toMatchObject({
    available: true,
    authorizationRequired: false
  })
  expect(
    assessSponsoredDelegation({ state: 'none', latestNonce: 2n, pendingNonce: 2n })
  ).toMatchObject({
    available: true,
    authorizationRequired: true,
    authorizationNonce: 2n
  })
  expect(
    assessSponsoredDelegation({ state: 'other', latestNonce: 2n, pendingNonce: 3n })
  ).toMatchObject({
    available: false,
    reason: 'pending-eoa'
  })
  expect(
    assessSponsoredDelegation({ state: 'contract', latestNonce: 0n, pendingNonce: 0n })
  ).toMatchObject({
    available: false,
    reason: 'contract'
  })
})

test('paymaster data checks the token, paymaster, and recomputed cap', () => {
  const encoded = paymasterData(RATE, 1_800_000_000n)
  const parsed = parseErc20PaymasterData(encoded)
  expect(parsed.token.toLowerCase()).toBe(USDC.address.toLowerCase())
  expect(parsed.exchangeRate).toBe(RATE)
  const matching = checkErc20PaymasterData({
    paymaster: PAYMASTER,
    paymasterData: encoded,
    expectedPaymaster: PAYMASTER,
    expectedToken: USDC.address,
    gas: GAS,
    maxFeePerGas: 1n,
    approveAmount: 14n
  })
  expect(matching.ok).toBe(true)
  expect(
    checkErc20PaymasterData({
      paymaster: PAYMASTER,
      paymasterData: encodeErc20PaymasterData({
        validUntil: 1_800_000_000n,
        validAfter: 0n,
        token: OTHER_DELEGATE,
        postOpGas: 0n,
        exchangeRate: RATE,
        paymasterValidationGasLimit: 1n,
        treasury: TREASURY,
        signature: `0x${'ab'.repeat(65)}`
      }),
      expectedPaymaster: PAYMASTER,
      expectedToken: USDC.address,
      gas: GAS,
      maxFeePerGas: 1n,
      approveAmount: 14n
    }).reason
  ).toBe('token')
  expect(
    checkErc20PaymasterData({
      paymaster: OTHER_DELEGATE,
      paymasterData: encoded,
      expectedPaymaster: PAYMASTER,
      expectedToken: USDC.address,
      gas: GAS,
      maxFeePerGas: 1n,
      approveAmount: 14n
    }).reason
  ).toBe('paymaster')
  expect(
    checkErc20PaymasterData({
      paymaster: PAYMASTER,
      paymasterData: encodeErc20PaymasterData({
        validUntil: 1_800_000_000n,
        validAfter: 0n,
        token: USDC.address,
        postOpGas: 0n,
        exchangeRate: RATE * 2n,
        paymasterValidationGasLimit: 1n,
        treasury: TREASURY,
        signature: `0x${'ab'.repeat(65)}`
      }),
      expectedPaymaster: PAYMASTER,
      expectedToken: USDC.address,
      gas: GAS,
      maxFeePerGas: 1n,
      approveAmount: 14n
    }).reason
  ).toBe('cap')
})

test('the gas worker retries an idempotent method once and does not retry send', async () => {
  let calls = 0
  const client = new EvmGasWorkerClient({
    origin: 'https://gas.example',
    now: () => 1_000,
    fetch: async () => {
      calls += 1
      if (calls === 1) return new Response('unavailable', { status: 500 })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x01' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  const result = await client.request(
    'eth_getUserOperationReceipt',
    ['0x' + 'ab'.repeat(32)],
    workerCall(1_000)
  )
  expect(calls).toBe(2)
  expect(result).toEqual({ stale: false, result: '0x01' })

  let sendCalls = 0
  const sender = new EvmGasWorkerClient({
    origin: 'https://gas.example',
    now: () => 1_000,
    fetch: async () => {
      sendCalls += 1
      return new Response('unavailable', { status: 500 })
    }
  })
  await expect(
    sender.request('eth_sendUserOperation', [], workerCall(1_000))
  ).rejects.toMatchObject({ name: 'GasWorkerError', kind: 'unavailable' })
  expect(sendCalls).toBe(1)
})

test('the gas worker circuit opens after three retriable failures and cools down', async () => {
  let now = 1_000
  let fail = true
  let calls = 0
  const client = new EvmGasWorkerClient({
    origin: 'https://gas.example',
    now: () => now,
    fetch: async () => {
      calls += 1
      if (fail) return new Response('unavailable', { status: 500 })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  const request = () =>
    client.request('pimlico_getUserOperationGasPrice', [], {
      chainId: CHAIN_ID,
      numericChainId: NUMERIC_CHAIN_ID,
      deadlineAt: now + 120_000
    })
  await expect(request()).rejects.toBeInstanceOf(GasWorkerError)
  expect(calls).toBe(2)
  await expect(request()).rejects.toMatchObject({ kind: 'degraded' })
  expect(calls).toBe(3)
  expect(client.isDegraded(CHAIN_ID)).toBe(true)
  await expect(request()).rejects.toMatchObject({ kind: 'degraded' })
  expect(calls).toBe(3)
  now += 60_000
  expect(client.isDegraded(CHAIN_ID)).toBe(false)
  fail = false
  await expect(request()).resolves.toMatchObject({ stale: false })
})

test('a newer gas quote drops the stale attempt', async () => {
  let release: (response: Response) => void = () => undefined
  const gate = new Promise<Response>(resolve => {
    release = resolve
  })
  const client = new EvmGasWorkerClient({
    origin: 'https://gas.example',
    now: () => 1_000,
    fetch: () => gate
  })
  const first = client.request('pimlico_getTokenQuotes', [{ tokens: [USDC.address] }], {
    ...workerCall(1_000),
    latestKey: 'quote-a'
  })
  const second = client.request('pimlico_getTokenQuotes', [{ tokens: [USDC.address] }], {
    ...workerCall(1_000),
    latestKey: 'quote-b'
  })
  release(
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { quotes: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  )
  const [stale, current] = await Promise.all([first, second])
  expect(stale.stale).toBe(true)
  expect(current).toMatchObject({ stale: false, result: { quotes: [] } })
})

test('token quotes include the entry point and chain id', async () => {
  let body: unknown
  const client = new EvmGasWorkerClient({
    origin: 'https://gas.example',
    now: () => 1_000,
    fetch: async (_input, init) => {
      body = JSON.parse(String(init?.body))
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: {
            quotes: [{ token: USDC.address, exchangeRate: '0x1', postOpGas: '0x0' }]
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
  })
  const rate = await createSponsoredGasWorker(client).getTokenRate(USDC.address, workerCall(1_000))
  expect(body).toMatchObject({
    method: 'pimlico_getTokenQuotes',
    params: [{ tokens: [USDC.address] }, ENTRY_POINT, '0x14a34']
  })
  expect(rate).toEqual({ exchangeRate: 1n, postOpGas: 0n })
})

test('eip-7702 authorization recovery uses the static signer', () => {
  const signer = recoverSponsoredAuthorizationAddress({
    chainId: 84532,
    address: DELEGATE,
    nonce: 0,
    yParity: 0,
    r: '0xc54090f79643fb0476ac91ae7bb3a822b07b76a3b4648a10ab42a61b0f3b8ed7',
    s: '0x067a2555007347554d80dce08e805ce21f4a01ecb282fea3989fa02f52300bb7'
  })
  expect(signer.toLowerCase()).toBe('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266')
  expect(() =>
    recoverSponsoredAuthorizationAddress({
      chainId: 84532,
      address: DELEGATE,
      nonce: 0,
      yParity: 0,
      r: `0x${'11'.repeat(32)}`,
      s: `0x${'22'.repeat(32)}`
    })
  ).toThrow(EvmGasPaymentError)
})

test('a fee token with no balance does not call the gas worker', async () => {
  const chains = createInitialProductChainRegistry('testnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))
  const chainId = parseChainId(CHAIN_ID).id
  const native = assets.list(chainId).find(entry => entry.asset.kind === 'native')
  if (!native) throw new Error('Base Sepolia native asset is missing')
  let workerCalls = 0
  const count = async () => {
    workerCalls += 1
    throw new Error('Gas worker was called for a fee token with no balance')
  }
  const orchestrator = new SponsoredTransferOrchestrator({
    now: () => 1_700_000_000_000,
    createId: () => 'gas-empty',
    networkMode: 'testnet',
    available: () => true,
    loadAccount: async () => ({
      walletId: 'wallet:gas',
      accountId: 'account:gas',
      address: SENDER,
      addressIndex: 0,
      keyDomainKind: 'software'
    }),
    chain: {
      async assertChain() {},
      async getCode() {
        return '0x'
      },
      async getNonce() {
        return 1n
      },
      async getNativeBalance() {
        return 0n
      },
      async call(_chainId, _to, data) {
        if (data.startsWith('0x70a08231')) return word(0n)
        return word(1n)
      }
    },
    worker: {
      async getGasPrice() {
        return count()
      },
      async getTokenRate() {
        return count()
      },
      async getStubPaymaster() {
        return count()
      },
      async estimateGas() {
        return count()
      },
      async getPaymasterData() {
        return count()
      },
      async sendUserOperation() {
        return count()
      },
      async getUserOperationReceipt() {
        return count()
      },
      async getUserOperationStatus() {
        return count()
      }
    },
    store: new MemorySponsoredReviewStore(),
    repository: new InMemoryTransactionRepository(),
    resolveAssets: async () => assets,
    signTypedData: async () => `0x${'11'.repeat(64)}1b`,
    signAuthorization: async () => {
      throw new Error('Authorization is not part of quoting')
    }
  })
  const quote = await orchestrator.estimate({
    chainId: CHAIN_ID,
    assetId: native.asset.id,
    recipient: RECIPIENT,
    amountRaw: '1000',
    feeTier: 'standard',
    executionMode: 'main',
    source: 'extension',
    phase: 'quote'
  })
  expect(workerCalls).toBe(0)
  expect(quote.tokens).toEqual([
    expect.objectContaining({
      unavailable: {
        message: 'Not enough of the fee token for the network fee.',
        retriable: false
      }
    })
  ])
})

test('confirming an undelegated account recovers the authorization signer directly', async () => {
  const chains = createInitialProductChainRegistry('testnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))
  const chainId = parseChainId(CHAIN_ID).id
  const native = assets.list(chainId).find(entry => entry.asset.kind === 'native')
  if (!native) throw new Error('Base Sepolia native asset is missing')
  const signer = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address
  const authorization = {
    chainId: NUMERIC_CHAIN_ID,
    address: DELEGATE,
    nonce: 0,
    yParity: 0 as const,
    r: '0xc54090f79643fb0476ac91ae7bb3a822b07b76a3b4648a10ab42a61b0f3b8ed7' as Hex,
    s: '0x067a2555007347554d80dce08e805ce21f4a01ecb282fea3989fa02f52300bb7' as Hex
  }
  const sent: Array<Readonly<Record<string, unknown>>> = []
  const now = 1_700_000_000_000
  const orchestrator = new SponsoredTransferOrchestrator({
    now: () => now,
    createId: () => 'gas-auth',
    networkMode: 'testnet',
    available: () => true,
    loadAccount: async () => ({
      walletId: 'wallet:gas',
      accountId: 'account:gas',
      address: signer,
      addressIndex: 0,
      keyDomainKind: 'software'
    }),
    chain: {
      async assertChain() {},
      async getCode() {
        return '0x'
      },
      async getNonce() {
        return 0n
      },
      async getNativeBalance() {
        return 10n ** 18n
      },
      async call() {
        return word(10n ** 12n)
      }
    },
    worker: {
      async getGasPrice() {
        const selected = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }
        return { selected, tiers: { low: selected, standard: selected, fast: selected } }
      },
      async getTokenRate() {
        return { exchangeRate: RATE, postOpGas: 0n }
      },
      async getStubPaymaster() {
        return {
          paymaster: PAYMASTER,
          paymasterData: '0x' as Hex,
          paymasterVerificationGasLimit: 1n,
          paymasterPostOpGasLimit: 1n
        }
      },
      async estimateGas() {
        return GAS
      },
      async getPaymasterData() {
        return {
          paymaster: PAYMASTER,
          paymasterData: paymasterData(RATE, BigInt(Math.floor(now / 1000) + 3600))
        }
      },
      async sendUserOperation(operation) {
        sent.push(operation)
        return `0x${'ab'.repeat(32)}`
      },
      async getUserOperationReceipt() {
        return null
      },
      async getUserOperationStatus() {
        return { state: 'submitted' }
      }
    },
    store: new MemorySponsoredReviewStore(),
    repository: new InMemoryTransactionRepository(),
    resolveAssets: async () => assets,
    signTypedData: async () => `0x${'11'.repeat(64)}1b`,
    signAuthorization: async request => ({
      ...authorization,
      nonce: Number(request.nonce),
      hash: hashAuthorization({
        chainId: authorization.chainId,
        address: authorization.address,
        nonce: Number(request.nonce)
      })
    })
  })
  const review = await orchestrator.prepare({
    chainId: CHAIN_ID,
    assetId: native.asset.id,
    recipient: RECIPIENT,
    amountRaw: '1000',
    feeTokenAssetId: createAssetId(chainId, 'erc20', USDC.address.toLowerCase()),
    feeTier: 'standard',
    executionMode: 'main',
    source: 'extension'
  })
  const submitted = await orchestrator.approve({
    id: review.transactionId,
    payloadFingerprint: review.payloadFingerprint
  })
  expect(submitted.status).toBe('broadcast')
  expect(sent[0]?.factory).toBe('0x7702')
  expect(sent[0]?.factoryData).toBe('0x')
  expect(sent[0]?.eip7702Auth).toMatchObject({
    chainId: '0x14a34',
    address: DELEGATE,
    nonce: '0x0',
    r: authorization.r,
    s: authorization.s
  })
  expect(
    recoverSponsoredAuthorizationAddress({
      ...authorization,
      nonce: 0
    }).toLowerCase()
  ).toBe(signer.toLowerCase())
})

test('sponsored sends persist a user operation submission without an unsigned transaction', async () => {
  const chains = createInitialProductChainRegistry('testnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))
  const chainId = parseChainId(CHAIN_ID).id
  const native = assets.list(chainId).find(entry => entry.asset.kind === 'native')
  const feeAssetId = createAssetId(chainId, 'erc20', USDC.address.toLowerCase())
  expect(native).toBeTruthy()
  expect(assets.get(parseAssetId(feeAssetId).id)).toBeTruthy()
  const hash = `0x${'cd'.repeat(32)}`
  const graph = createEvmTransferGraph({
    prepared: {
      kind: 'native-transfer',
      chainId,
      addressIndex: 0,
      from: SENDER,
      assetId: native!.asset.id,
      recipient: RECIPIENT,
      amountRaw: '1000',
      observedBlockNumber: '1',
      createdAt: 1_700_000_000_000,
      transaction: {
        type: 'eip1559',
        chainId: String(NUMERIC_CHAIN_ID),
        nonce: '1',
        maxFeePerGas: '1',
        maxPriorityFeePerGas: '1',
        gasLimit: '10',
        to: RECIPIENT,
        value: '1000',
        input: '0x',
        accessList: []
      }
    },
    scope: {
      keyDomainId: parseKeyDomainId('wallet:gas'),
      accountId: parseAccountId('account:gas')
    },
    transactionId: parseTransactionId('transaction:evm-gas:graph'),
    segmentId: parseTransactionSegmentId('segment:evm-gas:graph'),
    assets,
    feeAssetId,
    feeLimitRaw: '14',
    submission: {
      kind: 'user-operation',
      userOperationHash: hash,
      entryPoint: ENTRY_POINT,
      provider: 'pimlico',
      feeTokenAssetId: feeAssetId,
      validUntil: '1800000000'
    }
  })
  expect(graph.root.status).toBe('signed')
  expect(graph.segments[0]?.status).toBe('signed')
  expect(graph.segments[0]?.evidence?.externalReference).toBe(`user-operation:${hash}`)
  expect(graph.root.intent?.evm?.unsignedTransaction).toBeUndefined()
  expect(graph.root.intent?.feeLimit?.assetId).toBe(parseAssetId(feeAssetId).id)
  const parsed = parseTransactionGraph(JSON.parse(JSON.stringify(graph)))
  expect(parsed.root.intent?.submission).toMatchObject({
    kind: 'user-operation',
    userOperationHash: hash,
    provider: 'pimlico',
    validUntil: '1800000000'
  })
  expect(parsed.root.intent?.evm?.unsignedTransaction).toBeUndefined()
  expect(() => assertPersistableTransactionGraph(parsed)).not.toThrow()

  const missingEvidence = JSON.parse(JSON.stringify(graph)) as {
    segments: Array<{ evidence?: unknown }>
  }
  delete missingEvidence.segments[0]?.evidence
  expect(() => assertPersistableTransactionGraph(parseTransactionGraph(missingEvidence))).toThrow(
    'Transaction repository requires signed origin transaction evidence'
  )
})

test('sponsored review refresh, expiry, and uncertain send stay inside the reviewed cap', async () => {
  const chains = createInitialProductChainRegistry('testnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('testnet'))
  const chainId = parseChainId(CHAIN_ID).id
  const native = assets.list(chainId).find(entry => entry.asset.kind === 'native')
  if (!native) throw new Error('Base Sepolia native asset is missing')
  const feeAssetId = createAssetId(chainId, 'erc20', USDC.address.toLowerCase())
  const account: SponsoredAccount = {
    walletId: 'wallet:gas',
    accountId: 'account:gas',
    address: SENDER,
    addressIndex: 0,
    keyDomainKind: 'software'
  }
  const ours = `0xef0100${DELEGATE.slice(2).toLowerCase()}`
  const chain: SponsoredChainReader = {
    async assertChain() {},
    async getCode() {
      return ours
    },
    async getNonce() {
      return 1n
    },
    async getNativeBalance() {
      return 10n ** 18n
    },
    async call(_chainId, _to, data) {
      if (data.startsWith('0x7f5828d0') || data.includes(PAYMASTER.slice(2).toLowerCase()))
        return word(0n)
      return word(10n ** 12n)
    }
  }

  function harness(options?: { readonly recover?: Address; readonly code?: string }) {
    let now = 1_700_000_000_000
    let sequence = 0
    let rate = RATE
    const sent: Array<Readonly<Record<string, unknown>>> = []
    let send: (operation: Readonly<Record<string, unknown>>) => Promise<string> = async () => {
      throw new EvmGasPaymentError('gas-quote-timeout', 'Request timed out.', { retryable: true })
    }
    let receipt: { success: boolean; transactionHash?: string } | null = null
    let status: 'missing' | 'queued' | 'submitted' | 'included' | 'rejected' = 'missing'
    const store = new MemorySponsoredReviewStore()
    const repository = new InMemoryTransactionRepository()
    const orchestrator = new SponsoredTransferOrchestrator({
      now: () => now,
      createId: () => `gas-${++sequence}`,
      networkMode: 'testnet',
      available: () => true,
      loadAccount: async () => account,
      chain: options?.code ? { ...chain, getCode: async () => options.code ?? '0x' } : chain,
      worker: {
        async getGasPrice() {
          const selected = { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }
          return { selected, tiers: { low: selected, standard: selected, fast: selected } }
        },
        async getTokenRate() {
          return { exchangeRate: RATE, postOpGas: 0n }
        },
        async getStubPaymaster() {
          return {
            paymaster: PAYMASTER,
            paymasterData: '0x',
            paymasterVerificationGasLimit: 1n,
            paymasterPostOpGasLimit: 1n
          }
        },
        async estimateGas() {
          return GAS
        },
        async getPaymasterData() {
          return {
            paymaster: PAYMASTER,
            paymasterData: paymasterData(rate, BigInt(Math.floor(now / 1000) + 3600))
          }
        },
        async sendUserOperation(operation) {
          sent.push(operation)
          return send(operation)
        },
        async getUserOperationReceipt() {
          return receipt
        },
        async getUserOperationStatus() {
          return { state: status }
        }
      },
      store,
      repository,
      resolveAssets: async () => assets,
      signTypedData: async () => `0x${'11'.repeat(64)}1b`,
      signAuthorization: async request => ({
        chainId: request.chainId,
        address: request.delegateAddress,
        nonce: Number(request.nonce),
        yParity: 0,
        r: `0x${'11'.repeat(32)}`,
        s: `0x${'22'.repeat(32)}`,
        hash: hashAuthorization({
          chainId: request.chainId,
          address: request.delegateAddress,
          nonce: Number(request.nonce)
        })
      }),
      recoverAuthorization: async () => options?.recover ?? SENDER
    })
    const transfer = {
      chainId: CHAIN_ID,
      assetId: native.asset.id,
      recipient: RECIPIENT,
      amountRaw: '1000',
      feeTokenAssetId: feeAssetId,
      feeTier: 'standard' as const,
      executionMode: 'main' as const,
      source: 'extension' as const
    }
    return {
      orchestrator,
      store,
      repository,
      sent,
      transfer,
      setNow: (value: number) => {
        now = value
      },
      setRate: (value: bigint) => {
        rate = value
      },
      setSend: (next: typeof send) => {
        send = next
      },
      setReceipt: (next: typeof receipt) => {
        receipt = next
      },
      setStatus: (next: typeof status) => {
        status = next
      },
      now: () => now
    }
  }

  const quiet = harness()
  const prepared = await quiet.orchestrator.prepare(quiet.transfer)
  expect(prepared.graph).toBeNull()
  expect(BigInt(prepared.feeRaw)).toBe(14n)
  const original = await quiet.store.get(prepared.transactionId)
  if (!original) throw new Error('Missing review')
  quiet.setRate(RATE / 2n)
  const refreshed = await quiet.orchestrator.refresh({ id: prepared.transactionId })
  expect(refreshed.status).toBe('refreshed')
  if (refreshed.status !== 'refreshed') return
  expect(refreshed.silent).toBe(true)
  expect(refreshed.previousPendingId).toBe(prepared.transactionId)
  const replacement = await quiet.store.get(refreshed.pendingId)
  expect(replacement?.callData).toBe(original.callData)
  expect(replacement?.reviewedFeeCapRaw).toBe(original.reviewedFeeCapRaw)
  expect((await quiet.store.get(prepared.transactionId))?.phase).toBe('rejected')

  const raised = harness()
  const raisedReview = await raised.orchestrator.prepare(raised.transfer)
  raised.setRate(RATE * 2n)
  const changed = await raised.orchestrator.refresh({ id: raisedReview.transactionId })
  expect(changed.status).toBe('gas-fee-changed')
  if (changed.status !== 'gas-fee-changed') return
  expect(BigInt(changed.review.feeRaw)).toBeGreaterThan(BigInt(raisedReview.feeRaw))

  const expired = harness()
  const expiredReview = await expired.orchestrator.prepare(expired.transfer)
  expired.setNow(expiredReview.expiresAt)
  await expect(
    expired.orchestrator.refresh({ id: expiredReview.transactionId })
  ).resolves.toMatchObject({
    status: 'gas-quote-expired',
    message: 'Quote expired.'
  })
  await expect(
    expired.orchestrator.approve({
      id: expiredReview.transactionId,
      payloadFingerprint: expiredReview.payloadFingerprint
    })
  ).rejects.toMatchObject({ code: 'gas-quote-expired', message: 'Quote expired.' })

  const found = harness()
  const foundReview = await found.orchestrator.prepare(found.transfer)
  found.setReceipt({ success: true, transactionHash: `0x${'ef'.repeat(32)}` })
  const accepted = await found.orchestrator.approve({
    id: foundReview.transactionId,
    payloadFingerprint: foundReview.payloadFingerprint
  })
  expect(accepted.status).toBe('broadcast')
  expect(found.sent).toHaveLength(1)

  const missing = harness()
  const missingReview = await missing.orchestrator.prepare(missing.transfer)
  const interrupted = await missing.orchestrator.approve({
    id: missingReview.transactionId,
    payloadFingerprint: missingReview.payloadFingerprint
  })
  expect(interrupted.status).toBe('signed-pending-broadcast')
  expect(missing.sent).toHaveLength(1)
  missing.setSend(async () => interrupted.userOperationHash)
  const resumed = await missing.orchestrator.resume({ id: missingReview.transactionId })
  expect(resumed.status).toBe('broadcast')
  expect(missing.sent).toHaveLength(2)
  expect(missing.sent[1]).toEqual(missing.sent[0])

  const closed = harness()
  const closedReview = await closed.orchestrator.prepare(closed.transfer)
  const pending = await closed.orchestrator.approve({
    id: closedReview.transactionId,
    payloadFingerprint: closedReview.payloadFingerprint
  })
  expect(pending.status).toBe('signed-pending-broadcast')
  const stored = await closed.store.get(closedReview.transactionId)
  if (!stored) throw new Error('Missing signed review')
  closed.setNow(Number(stored.validUntil) * 1000 + 1)
  await expect(
    closed.orchestrator.resume({ id: closedReview.transactionId })
  ).rejects.toMatchObject({
    code: 'gas-quote-expired',
    message: 'Fee quote expired before the transfer was sent. Start a new send.'
  })
  expect(closed.sent).toHaveLength(1)
  const failed = await closed.repository.get(
    {
      keyDomainId: parseKeyDomainId(account.walletId),
      accountId: parseAccountId(account.accountId)
    },
    parseTransactionId(closedReview.transactionId)
  )
  expect(failed?.root.status).toBe('failed')

  const mismatch = harness({ recover: OTHER_DELEGATE, code: '0x' })
  const mismatchReview = await mismatch.orchestrator.prepare(mismatch.transfer)
  await expect(
    mismatch.orchestrator.approve({
      id: mismatchReview.transactionId,
      payloadFingerprint: mismatchReview.payloadFingerprint
    })
  ).rejects.toMatchObject({ code: 'account-rejected' })
  expect(mismatch.sent).toHaveLength(0)
})

test('sponsored monitor decisions use the user operation receipt', () => {
  const hash = `0x${'ef'.repeat(32)}`
  expect(
    interpretSponsoredUserOperation({
      poll: { kind: 'receipt', success: true, transactionHash: hash },
      segmentStatus: 'broadcast',
      validUntil: 100n,
      now: 1_000
    })
  ).toEqual({ action: 'included', transactionHash: hash })
  expect(
    interpretSponsoredUserOperation({
      poll: { kind: 'receipt', success: false, transactionHash: hash },
      segmentStatus: 'confirming',
      validUntil: 100n,
      now: 1_000
    }).action
  ).toBe('failed')
  expect(
    interpretSponsoredUserOperation({
      poll: { kind: 'pending', state: 'submitted' },
      segmentStatus: 'broadcast',
      validUntil: 100n,
      now: 1_000
    }).action
  ).toBe('unchanged')
  expect(
    interpretSponsoredUserOperation({
      poll: { kind: 'missing' },
      segmentStatus: 'broadcast',
      validUntil: 10n,
      now: 10_000 + 120_000 + 1
    })
  ).toEqual({ action: 'failed', code: 'dropped' })
  expect(
    interpretSponsoredUserOperation({
      poll: { kind: 'query-failed' },
      segmentStatus: 'final',
      validUntil: 1n,
      now: 9_000_000
    }).action
  ).toBe('unchanged')
})

test('sponsored gas messages are extension pages only', () => {
  const extensionId = 'extension-id'
  const page = { id: extensionId, url: `chrome-extension://${extensionId}/index.html` }
  const content = {
    id: extensionId,
    url: 'https://dapp.example/',
    origin: 'https://dapp.example',
    tab: { id: 1 },
    frameId: 0
  }
  const types = [
    'ESTIMATE_EVM_GAS_PAYMENT_QUOTE',
    'PREPARE_EVM_SPONSORED_TRANSFER',
    'REFRESH_EVM_SPONSORED_TRANSFER',
    'APPROVE_EVM_SPONSORED_TRANSFER',
    'RESUME_EVM_SPONSORED_TRANSFER'
  ]
  for (const type of types) {
    expect(isTrustedRuntimeMessageSender(type, page, extensionId)).toBe(true)
    expect(isTrustedRuntimeMessageSender(type, content, extensionId)).toBe(false)
  }
  expect(
    parseTrustedExtensionRuntimeMessage({
      type: 'PREPARE_EVM_SPONSORED_TRANSFER',
      chainId: CHAIN_ID,
      assetId: 'eip155:84532/slip44:60',
      recipient: RECIPIENT,
      amountRaw: '1000',
      feeTokenAssetId: 'eip155:84532/erc20:0x036cbd53842c5426634e7929541ec2318f3dcf7e',
      feeTier: 'standard',
      executionMode: 'main'
    }).type
  ).toBe('PREPARE_EVM_SPONSORED_TRANSFER')
  expect(() =>
    parseTrustedExtensionRuntimeMessage({
      type: 'APPROVE_EVM_SPONSORED_TRANSFER',
      transactionId: 'review-1',
      payloadFingerprint: 'ab'.repeat(32),
      rawUserOperation: '0x'
    })
  ).toThrow()
})
