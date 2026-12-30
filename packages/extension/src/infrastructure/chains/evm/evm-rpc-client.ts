import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import {
  EVM_APPROVAL_SIMULATION_NOTICE,
  EVM_MINIMUM_RETURN_NOTICE
} from '@/core/chains/evm/runtime-contract'
import { parseChainId } from '@/core/chains/registry'
import { FetchResponseTooLargeError, FetchTimeoutError } from '@/lib/fetch'
import type { EvmDAppReadMethod } from '@/core/dapp/eip1193'
import { fetchJsonRpcResponse } from '../json-rpc-failover-fetch'
import { padEvmGasEstimate } from './evm-fee-tier'

export const EVM_RPC_ERROR_CODES = Object.freeze([
  'cancelled',
  'timeout',
  'network-unavailable',
  'rate-limited',
  'unauthorized',
  'invalid-response',
  'chain-mismatch',
  'rpc-error'
] as const)

export type EvmRpcErrorCode = (typeof EVM_RPC_ERROR_CODES)[number]

export class EvmRpcError extends Error {
  readonly code: EvmRpcErrorCode
  readonly rpcCode?: number
  readonly rpcMessage?: string
  readonly rpcMethod?: string

  constructor(
    code: EvmRpcErrorCode,
    message: string,
    rpcError?: Readonly<{ code: number; message: string }>,
    rpcMethod?: string,
    cause: unknown = rpcError
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'EvmRpcError'
    this.code = code
    this.rpcCode = rpcError?.code
    this.rpcMessage = rpcError?.message
    this.rpcMethod = rpcMethod
  }
}

const MINIMUM_RETURN_REVERT_MESSAGE =
  /^(?:execution reverted:\s*)?min return not reached(?:[ \t]*:[ \t]*0x08c379a0(?:[0-9a-f]{2})*(?:[0-9a-f]?(?:\.{3}|…))?)?$/i

export function isEvmMinimumReturnRevert(code: unknown, message: unknown): boolean {
  return (
    code === 3 && typeof message === 'string' && MINIMUM_RETURN_REVERT_MESSAGE.test(message.trim())
  )
}

export class EvmSequentialSimulationRevertedError extends Error {
  readonly name = 'EvmSequentialSimulationRevertedError'

  constructor(cause?: unknown, call: 'approval' | 'swap' | 'sequence' = 'sequence') {
    super(
      call === 'approval'
        ? EVM_APPROVAL_SIMULATION_NOTICE
        : isRecord(cause) && isEvmMinimumReturnRevert(cause.code, cause.message)
          ? EVM_MINIMUM_RETURN_NOTICE
          : 'The approval or Swap transaction reverted during simulation.',
      isRecord(cause) ? { cause } : undefined
    )
  }
}

export interface EvmRpcClientConfig {
  readonly chainId: string
  readonly rpcUrl: string
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

export interface EvmBalanceRpc {
  readonly assertExpectedChain: (signal?: AbortSignal) => Promise<void>
  readonly getNativeBalance: (address: string, signal?: AbortSignal) => Promise<string>
  readonly getErc20Balance: (
    contract: string,
    address: string,
    signal?: AbortSignal
  ) => Promise<string>
}

export interface EvmContractRpc {
  readonly assertExpectedChain: (signal?: AbortSignal) => Promise<void>
  readonly getCode: (address: string, signal?: AbortSignal, purpose?: 'metadata') => Promise<string>
  readonly callContract: (address: string, data: string, signal?: AbortSignal) => Promise<string>
}

export interface EvmRpcCall {
  readonly from: string
  readonly to: string
  readonly valueRaw: string
  readonly data: string
}

export type EvmRpcBlockTag = 'latest' | 'pending'

export interface EvmDAppRpcCall {
  readonly from?: string
  readonly to: string
  readonly valueRaw: string
  readonly data: string
}

/** Temporary sender native-balance override for one estimate or simulation RPC. */
export interface EvmSenderBalanceOverride {
  readonly address: string
  readonly balanceRaw: string
}

const EVM_STATION_ESTIMATE_HEADROOM = 100n * 10n ** 18n
const MAXIMUM_UINT256 = (1n << 256n) - 1n

/** Enough native balance for Gas Station fee quotes when the sender cannot yet pay gas. */
export function evmStationEstimateOverrideBalance(
  nativeBalance: bigint,
  transactionValue: bigint
): string {
  if (nativeBalance < 0n || transactionValue < 0n) {
    throw new Error('Invalid EVM station override balance')
  }
  const floor = nativeBalance > transactionValue ? nativeBalance : transactionValue
  const override = floor + EVM_STATION_ESTIMATE_HEADROOM
  return (override > MAXIMUM_UINT256 ? MAXIMUM_UINT256 : override).toString()
}

export function isEvmStateOverrideUnsupported(error: unknown): boolean {
  if (!(error instanceof EvmRpcError) || error.code !== 'rpc-error') return false
  const message = `${error.message} ${error.rpcMessage ?? ''}`.toLowerCase()
  return /too many arguments|unexpected param|invalid params|expected at most 2|state override/.test(
    message
  )
}

export interface EvmDAppReadRpc {
  readonly requestDAppRead: (
    method: EvmDAppReadMethod,
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    purpose?: 'history'
  ) => Promise<unknown>
  readonly getCode: EvmContractRpc['getCode']
  readonly call: (
    call: EvmDAppRpcCall,
    blockTag: EvmRpcBlockTag,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ) => Promise<string>
  readonly getTransactionCount: (
    address: string,
    blockTag: EvmRpcBlockTag,
    signal?: AbortSignal
  ) => Promise<string>
  readonly estimateGas: (
    call: EvmDAppRpcCall,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ) => Promise<string>
}

export interface EvmLatestBlockFee {
  readonly blockNumber: string
  readonly baseFeePerGas: string | null
}

export interface EvmTransactionRpc {
  readonly assertExpectedChain: (signal?: AbortSignal) => Promise<void>
  readonly getCode?: (address: string, signal?: AbortSignal) => Promise<string>
  readonly getNativeBalance: (address: string, signal?: AbortSignal) => Promise<string>
  readonly getPendingNonce: (address: string, signal?: AbortSignal) => Promise<string>
  readonly simulateCall: (
    call: EvmRpcCall,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ) => Promise<string>
  readonly estimateGas: (
    call: EvmRpcCall,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ) => Promise<string>
  readonly getMaximumPriorityFeePerGas: (signal?: AbortSignal) => Promise<string>
  readonly getGasPrice: (signal?: AbortSignal) => Promise<string>
  readonly getLatestBlockFee: (signal?: AbortSignal) => Promise<EvmLatestBlockFee>
  readonly getOpStackL1FeeUpperBound?: (
    unsignedTxSize: number,
    signal?: AbortSignal
  ) => Promise<string>
}

export interface EvmSequentialSimulationRpc {
  readonly estimateGasAfterCall: (
    precedingCall: EvmRpcCall,
    transaction: EvmRpcCall,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ) => Promise<string | null>
}

export interface EvmTransactionReceipt {
  readonly transactionHash: string
  readonly blockHash: string
  readonly blockNumber: string
  readonly status: 'success' | 'failed'
  readonly logs?: readonly EvmReceiptLog[]
}

export interface EvmReceiptLog {
  readonly address: string
  readonly topics: readonly string[]
  readonly data: string
}

export type EvmTransactionLocation =
  | { readonly status: 'unknown' }
  | { readonly status: 'pending' }
  | {
      readonly status: 'included'
      readonly blockHash: string
      readonly blockNumber: string
    }

export interface EvmBroadcastRpc {
  readonly broadcastRawTransaction: (
    rawTransaction: string,
    signal?: AbortSignal
  ) => Promise<string>
  readonly getTransactionReceipt: (
    transactionHash: string,
    signal?: AbortSignal
  ) => Promise<EvmTransactionReceipt | null>
  readonly getTransactionLocation: (
    transactionHash: string,
    signal?: AbortSignal
  ) => Promise<EvmTransactionLocation>
  readonly hasTransaction: (transactionHash: string, signal?: AbortSignal) => Promise<boolean>
  readonly getFinalizedBlockNumber: (signal?: AbortSignal) => Promise<string>
}

export type EvmNonceQueueRpc = Pick<EvmTransactionRpc, 'assertExpectedChain' | 'getPendingNonce'> &
  Pick<EvmDAppReadRpc, 'getTransactionCount'> &
  Pick<EvmBroadcastRpc, 'getTransactionLocation' | 'getTransactionReceipt'>

export interface EvmNonceQueueEndpointSelector {
  readonly withNonceQueueEndpoint: <Result>(
    operation: (rpc: EvmNonceQueueRpc) => Promise<Result>,
    signal?: AbortSignal
  ) => Promise<Result>
}

const DEFAULT_MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const MAXIMUM_TIMEOUT_MS = 60_000
const MAXIMUM_RESPONSE_BYTES = 4 * 1024 * 1024
const ETHEREUM_MAINNET_MAX_TRANSACTION_GAS = 1n << 24n
const ARBITRUM_NODE_INTERFACE = '0x00000000000000000000000000000000000000c8'
const ARBITRUM_GAS_ESTIMATE_ABI = parseAbi([
  'function gasEstimateL1Component(address to, bool contractCreation, bytes data) returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)'
])
const OP_STACK_GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000f'
const OP_STACK_L1_FEE_ABI = parseAbi([
  'function getL1FeeUpperBound(uint256 unsignedTxSize) view returns (uint256)'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): boolean {
  const allowed = new Set([...required, ...optional])
  return (
    required.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    Object.keys(value).every(key => allowed.has(key))
  )
}

function parseRpcUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid EVM RPC URL')
  }
  const localDevelopmentHost =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && localDevelopmentHost)) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error('EVM RPC URL must be a credential-free HTTPS endpoint')
  }
  return url.toString()
}

function parseExpectedChainId(value: string): { readonly caip2: string; readonly numeric: bigint } {
  const parsed = parseChainId(value)
  if (parsed.namespace !== 'eip155' || !/^(0|[1-9][0-9]*)$/.test(parsed.reference)) {
    throw new Error('Invalid EVM chain ID')
  }
  return Object.freeze({ caip2: parsed.id, numeric: BigInt(parsed.reference) })
}

function parseQuantity(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)) {
    throw new EvmRpcError('invalid-response', `Invalid ${label}`)
  }
  const parsed = BigInt(value)
  if (parsed.toString().length > 128) {
    throw new EvmRpcError('invalid-response', `${label} exceeds the supported range`)
  }
  return parsed
}

function parseAddress(value: string, label: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function parseData(value: string, label: string): string {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(value) || value.length > 2 + 128 * 1024 * 2) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function parseHash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new EvmRpcError('invalid-response', `Invalid ${label}`)
  }
  return value.toLowerCase()
}

function parseRawAmount(value: string, label: string): bigint {
  if (!/^(0|[1-9][0-9]{0,77})$/.test(value)) throw new Error(`Invalid ${label}`)
  const amount = BigInt(value)
  if (amount >= 1n << 256n) throw new Error(`Invalid ${label}`)
  return amount
}

function toRpcQuantity(value: bigint): string {
  return `0x${value.toString(16)}`
}

function rpcCall(call: EvmDAppRpcCall): Readonly<Record<string, string>> {
  return Object.freeze({
    ...(call.from === undefined ? {} : { from: parseAddress(call.from, 'EVM call sender') }),
    to: parseAddress(call.to, 'EVM call recipient'),
    value: toRpcQuantity(parseRawAmount(call.valueRaw, 'EVM call value')),
    data: parseData(call.data, 'EVM call data')
  })
}

function rpcStateOverride(
  call: EvmDAppRpcCall,
  stateOverride?: EvmSenderBalanceOverride
): Readonly<Record<string, Readonly<{ balance: string }>>> | undefined {
  if (stateOverride === undefined || call.from === undefined) return undefined
  const sender = parseAddress(call.from, 'EVM call sender')
  const address = parseAddress(stateOverride.address, 'EVM state override address')
  if (address.toLowerCase() !== sender.toLowerCase()) {
    throw new Error('EVM state override address must match the call sender')
  }
  return Object.freeze({
    [sender]: Object.freeze({
      balance: toRpcQuantity(parseRawAmount(stateOverride.balanceRaw, 'EVM state override balance'))
    })
  })
}

function readSequentialSimulation(
  result: unknown,
  block: bigint
):
  | { kind: 'success'; block: bigint; gas: bigint }
  | {
      kind: 'approval-reverted' | 'swap-reverted'
      block: bigint
      error: EvmSequentialSimulationRevertedError
    }
  | null {
  if (!Array.isArray(result) || result.length !== 1 || !isRecord(result[0])) return null
  const { number, calls } = result[0]
  if (!Array.isArray(calls) || calls.length !== 2) return null
  const [preceding, transaction] = calls
  if (!isRecord(preceding) || !isRecord(transaction)) return null
  const simulatedBlock = parseQuantity(number, 'simulation block number')
  if (simulatedBlock !== block && simulatedBlock !== block + 1n) return null
  if (preceding.status !== '0x0' && preceding.status !== '0x1') return null
  if (preceding.status === '0x0' || preceding.returnData === `0x${'0'.repeat(64)}`) {
    const cause = isRecord(preceding.error)
      ? preceding.error
      : { status: preceding.status, returnData: preceding.returnData }
    return {
      kind: 'approval-reverted',
      block: simulatedBlock,
      error: new EvmSequentialSimulationRevertedError(cause, 'approval')
    }
  }
  if (transaction.status === '0x0') {
    return {
      kind: 'swap-reverted',
      block: simulatedBlock,
      error: new EvmSequentialSimulationRevertedError(transaction.error, 'swap')
    }
  }
  if (transaction.status !== '0x1') return null
  const gas = parseQuantity(transaction.gasUsed, 'simulation gas used')
  return gas > 0n && gas < 2n ** 64n ? { kind: 'success', block: simulatedBlock, gas } : null
}

function isRpcErrorObject(value: unknown): value is Readonly<{ code: number; message: string }> {
  return (
    isRecord(value) &&
    hasExactKeys(value, ['code', 'message'], ['data']) &&
    Number.isSafeInteger(value.code) &&
    typeof value.message === 'string' &&
    value.message.length > 0 &&
    value.message.length <= 4_096
  )
}

function parseRpcError(value: unknown, method: string): Error {
  if (
    method === 'eth_simulateV1' &&
    isRecord(value) &&
    (value.code === 3 ||
      (typeof value.message === 'string' && /^execution reverted\b/i.test(value.message)))
  ) {
    return new EvmSequentialSimulationRevertedError(value)
  }
  if (!isRpcErrorObject(value)) {
    return new EvmRpcError('invalid-response', 'Invalid EVM RPC error response', undefined, method)
  }
  return new EvmRpcError(
    value.code === -32_005 || value.code === -32_016 ? 'rate-limited' : 'rpc-error',
    'EVM RPC request failed',
    value,
    method
  )
}

function mapHttpError(status: number, method: string): EvmRpcError {
  if (status === 401 || status === 403) {
    return new EvmRpcError('unauthorized', 'EVM RPC authorization failed', undefined, method)
  }
  if (status === 429) {
    return new EvmRpcError('rate-limited', 'EVM RPC rate limit exceeded', undefined, method)
  }
  return new EvmRpcError(
    'network-unavailable',
    'EVM RPC endpoint is unavailable',
    undefined,
    method
  )
}

export function createEvmRpcClient(
  config: EvmRpcClientConfig,
  fetchImplementation?: typeof fetch
): EvmBalanceRpc &
  EvmContractRpc &
  EvmTransactionRpc &
  EvmBroadcastRpc &
  EvmDAppReadRpc &
  EvmSequentialSimulationRpc {
  const expectedChain = parseExpectedChainId(config.chainId)
  const rpcUrl = parseRpcUrl(config.rpcUrl)
  const timeoutMs = config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const maximumResponseBytes = config.maximumResponseBytes ?? DEFAULT_MAXIMUM_RESPONSE_BYTES
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAXIMUM_TIMEOUT_MS) {
    throw new Error('Invalid EVM RPC timeout')
  }
  if (
    !Number.isSafeInteger(maximumResponseBytes) ||
    maximumResponseBytes < 1_024 ||
    maximumResponseBytes > MAXIMUM_RESPONSE_BYTES
  ) {
    throw new Error('Invalid EVM RPC response limit')
  }

  let requestId = 0

  const request = async (
    method:
      | EvmDAppReadMethod
      | 'eth_chainId'
      | 'eth_getCode'
      | 'eth_getBalance'
      | 'eth_call'
      | 'eth_getTransactionCount'
      | 'eth_estimateGas'
      | 'eth_simulateV1'
      | 'eth_maxPriorityFeePerGas'
      | 'eth_getBlockByNumber'
      | 'eth_sendRawTransaction'
      | 'eth_getTransactionByHash'
      | 'eth_getTransactionReceipt',
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    externalSignal?: AbortSignal,
    purpose?: 'metadata' | 'history'
  ): Promise<unknown> => {
    if (externalSignal?.aborted) {
      throw new EvmRpcError('cancelled', 'EVM RPC request was cancelled', undefined, method)
    }
    requestId = requestId >= 2_147_483_647 ? 1 : requestId + 1
    const id = requestId

    try {
      const response = await fetchJsonRpcResponse(
        rpcUrl,
        { jsonrpc: '2.0', id, method, params },
        { timeoutMs, maxBytes: maximumResponseBytes, signal: externalSignal, purpose },
        fetchImplementation
      )
      if (!response.ok) throw mapHttpError(response.status, method)
      if (!response.validJson) {
        if (method !== 'eth_simulateV1') {
          console.error(`[EVM RPC] ${method} returned invalid JSON`)
        }
        throw new EvmRpcError('invalid-response', 'EVM RPC response is not valid JSON')
      }
      const decoded = response.body
      if (!isRecord(decoded) || decoded.jsonrpc !== '2.0' || decoded.id !== id) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM RPC response envelope')
      }
      if (Object.prototype.hasOwnProperty.call(decoded, 'error')) {
        if (!hasExactKeys(decoded, ['jsonrpc', 'id', 'error'])) {
          throw new EvmRpcError('invalid-response', 'Invalid EVM RPC error envelope')
        }
        throw parseRpcError(decoded.error, method)
      }
      if (!hasExactKeys(decoded, ['jsonrpc', 'id', 'result'])) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM RPC result envelope')
      }
      return decoded.result
    } catch (error) {
      if (error instanceof EvmRpcError || error instanceof EvmSequentialSimulationRevertedError) {
        throw error
      }
      if (method !== 'eth_simulateV1') {
        console.error(`[EVM RPC] ${method} request failed`, error)
      }
      if (externalSignal?.aborted || error instanceof FetchTimeoutError) {
        throw new EvmRpcError(
          externalSignal?.aborted ? 'cancelled' : 'timeout',
          externalSignal?.aborted ? 'EVM RPC request was cancelled' : 'EVM RPC request timed out',
          undefined,
          method
        )
      }
      if (error instanceof FetchResponseTooLargeError) {
        throw new EvmRpcError('invalid-response', 'EVM RPC response exceeds the allowed size')
      }
      throw new EvmRpcError(
        'network-unavailable',
        'EVM RPC request failed',
        undefined,
        method,
        error
      )
    }
  }

  const assertExpectedChain = async (signal?: AbortSignal) => {
    const actualChainId = parseQuantity(await request('eth_chainId', [], signal), 'chain ID')
    if (actualChainId !== expectedChain.numeric) {
      throw new EvmRpcError('chain-mismatch', 'EVM RPC endpoint returned the wrong chain')
    }
  }

  const getTransactionLocation = async (
    transactionHash: string,
    signal?: AbortSignal
  ): Promise<EvmTransactionLocation> => {
    const expectedHash = parseHash(transactionHash, 'transaction hash')
    const result = await request('eth_getTransactionByHash', [expectedHash], signal)
    if (result === null) return Object.freeze({ status: 'unknown' })
    if (!isRecord(result)) {
      throw new EvmRpcError('invalid-response', 'Invalid EVM transaction response')
    }
    if (parseHash(result.hash, 'transaction hash') !== expectedHash) {
      throw new EvmRpcError('invalid-response', 'EVM transaction hash does not match')
    }
    if (result.blockHash === null && result.blockNumber === null) {
      return Object.freeze({ status: 'pending' })
    }
    if (result.blockHash === null || result.blockNumber === null) {
      throw new EvmRpcError('invalid-response', 'Invalid EVM transaction inclusion')
    }
    return Object.freeze({
      status: 'included',
      blockHash: parseHash(result.blockHash, 'transaction block hash'),
      blockNumber: parseQuantity(result.blockNumber, 'transaction block number').toString()
    })
  }

  const call = async (
    call: EvmDAppRpcCall,
    blockTag: EvmRpcBlockTag,
    signal?: AbortSignal,
    stateOverride?: EvmSenderBalanceOverride
  ): Promise<string> => {
    const override = rpcStateOverride(call, stateOverride)
    const result = await request(
      'eth_call',
      override === undefined ? [rpcCall(call), blockTag] : [rpcCall(call), blockTag, override],
      signal
    )
    if (
      typeof result !== 'string' ||
      !/^0x(?:[0-9a-fA-F]{2})*$/.test(result) ||
      result.length > 2 + 128 * 1024 * 2
    ) {
      throw new EvmRpcError('invalid-response', 'Invalid EVM contract call response')
    }
    return result.toLowerCase()
  }

  const getTransactionCount = async (
    address: string,
    blockTag: EvmRpcBlockTag,
    signal?: AbortSignal
  ): Promise<string> =>
    parseQuantity(
      await request(
        'eth_getTransactionCount',
        [parseAddress(address, 'EVM address'), blockTag],
        signal
      ),
      'transaction count'
    ).toString()

  return Object.freeze({
    assertExpectedChain,
    requestDAppRead: async (
      method: EvmDAppReadMethod,
      params: readonly unknown[] | Readonly<Record<string, unknown>>,
      signal?: AbortSignal,
      purpose?: 'history'
    ) => request(method, params, signal, purpose),
    getNativeBalance: async (address: string, signal?: AbortSignal) =>
      parseQuantity(
        await request('eth_getBalance', [parseAddress(address, 'EVM address'), 'latest'], signal),
        'native balance'
      ).toString(),
    getErc20Balance: async (contract: string, address: string, signal?: AbortSignal) => {
      const parsedContract = parseAddress(contract, 'ERC-20 contract')
      const parsedAddress = parseAddress(address, 'EVM address')
      const data = `0x70a08231${parsedAddress.slice(2).padStart(64, '0')}`
      const result = await request('eth_call', [{ to: parsedContract, data }, 'latest'], signal)
      if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) {
        throw new EvmRpcError('invalid-response', 'Invalid ERC-20 balance response')
      }
      return BigInt(result).toString()
    },
    getCode: async (address: string, signal?: AbortSignal, purpose?: 'metadata') => {
      const result = await request(
        'eth_getCode',
        [parseAddress(address, 'EVM contract'), 'latest'],
        signal,
        purpose
      )
      if (
        typeof result !== 'string' ||
        !/^0x(?:[0-9a-fA-F]{2})*$/.test(result) ||
        result.length > 2 + 128 * 1024 * 2
      ) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM contract code response')
      }
      return result.toLowerCase()
    },
    callContract: async (address: string, data: string, signal?: AbortSignal) => {
      const result = await request(
        'eth_call',
        [
          { to: parseAddress(address, 'EVM contract'), data: parseData(data, 'EVM call data') },
          'latest'
        ],
        signal
      )
      if (
        typeof result !== 'string' ||
        !/^0x(?:[0-9a-fA-F]{2})*$/.test(result) ||
        result.length > 2 + 128 * 1024 * 2
      ) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM contract call response')
      }
      return result.toLowerCase()
    },
    getTransactionCount,
    getPendingNonce: (address: string, signal?: AbortSignal) =>
      getTransactionCount(address, 'pending', signal),
    call,
    simulateCall: (
      rpcCall: EvmRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => call(rpcCall, 'pending', signal, stateOverride),
    estimateGas: async (
      call: EvmDAppRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => {
      const override = rpcStateOverride(call, stateOverride)
      return parseQuantity(
        await request(
          'eth_estimateGas',
          override === undefined ? [rpcCall(call)] : [rpcCall(call), 'latest', override],
          signal
        ),
        'gas estimate'
      ).toString()
    },
    estimateGasAfterCall: async (
      precedingCall: EvmRpcCall,
      transaction: EvmRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => {
      const preceding = rpcCall(precedingCall)
      const swap = rpcCall(transaction)
      const override = rpcStateOverride(precedingCall, stateOverride)
      const block = parseQuantity(await request('eth_blockNumber', [], signal), 'block number')
      const blockTag = toRpcQuantity(block)
      const simulate = async (gas?: bigint) =>
        readSequentialSimulation(
          await request(
            'eth_simulateV1',
            [
              {
                blockStateCalls: [
                  {
                    calls: [
                      preceding,
                      gas === undefined ? swap : { ...swap, gas: toRpcQuantity(gas) }
                    ],
                    ...(override === undefined ? {} : { stateOverrides: override })
                  }
                ],
                validation: false
              },
              blockTag
            ],
            signal
          ),
          block
        )
      const simulation = await simulate()
      if (!simulation) return null
      if (simulation.kind !== 'success') throw simulation.error
      const arbitrum = expectedChain.numeric === 42161n || expectedChain.numeric === 421614n
      const postingGas = arbitrum
        ? await (async () => {
            const data = encodeFunctionData({
              abi: ARBITRUM_GAS_ESTIMATE_ABI,
              args: [swap.to as `0x${string}`, false, swap.data as `0x${string}`]
            })
            const result = await request(
              'eth_call',
              [{ from: swap.from, to: ARBITRUM_NODE_INTERFACE, data }, blockTag],
              signal
            )
            const [gas] = decodeFunctionResult({
              abi: ARBITRUM_GAS_ESTIMATE_ABI,
              data: parseData(result as string, 'Arbitrum posting gas estimate') as `0x${string}`
            })
            return gas
          })()
        : 0n
      const paddedLimit = padEvmGasEstimate(simulation.gas + postingGas)
      const ethereumMainnet = expectedChain.numeric === 1n
      const bnbMainnet = expectedChain.numeric === 56n
      const gasLimit =
        ethereumMainnet && paddedLimit > ETHEREUM_MAINNET_MAX_TRANSACTION_GAS
          ? ETHEREUM_MAINNET_MAX_TRANSACTION_GAS
          : paddedLimit
      if (gasLimit >= 2n ** 64n) return null
      const cap = gasLimit - postingGas
      const capped = await simulate(cap)
      if (capped?.block !== simulation.block) return null
      if (capped.kind === 'success') return capped.gas <= cap ? gasLimit.toString() : null
      if (bnbMainnet && capped.kind === 'approval-reverted') throw capped.error
      if (capped.kind !== 'swap-reverted' || (!ethereumMainnet && !bnbMainnet && !arbitrum)) {
        return null
      }

      const doubledCap = cap * 2n
      const wideCap =
        ethereumMainnet && doubledCap > ETHEREUM_MAINNET_MAX_TRANSACTION_GAS
          ? ETHEREUM_MAINNET_MAX_TRANSACTION_GAS
          : doubledCap
      const wideGasLimit = wideCap + postingGas
      if (wideCap > cap && wideGasLimit < 2n ** 64n) {
        const wide = await simulate(wideCap).catch(error => {
          if (bnbMainnet && error instanceof EvmRpcError) throw capped.error
          throw error
        })
        if (wide?.block === simulation.block) {
          if (wide.kind === 'success' && wide.gas <= wideCap) return wideGasLimit.toString()
          if (bnbMainnet && wide.kind !== 'success') throw wide.error
        }
      }
      if (bnbMainnet) throw capped.error
      return null
    },
    getMaximumPriorityFeePerGas: async (signal?: AbortSignal) =>
      parseQuantity(
        await request('eth_maxPriorityFeePerGas', [], signal),
        'maximum priority fee per gas'
      ).toString(),
    getLatestBlockFee: async (signal?: AbortSignal) => {
      const result = await request('eth_getBlockByNumber', ['latest', false], signal)
      if (!isRecord(result)) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM latest block response')
      }
      return Object.freeze({
        blockNumber: parseQuantity(result.number, 'latest block number').toString(),
        baseFeePerGas:
          result.baseFeePerGas === undefined || result.baseFeePerGas === null
            ? null
            : parseQuantity(result.baseFeePerGas, 'latest base fee per gas').toString()
      })
    },
    getGasPrice: async (signal?: AbortSignal) =>
      parseQuantity(await request('eth_gasPrice', [], signal), 'gas price').toString(),
    getOpStackL1FeeUpperBound: async (unsignedTxSize: number, signal?: AbortSignal) => {
      if (!Number.isSafeInteger(unsignedTxSize) || unsignedTxSize <= 0) {
        throw new EvmRpcError('invalid-response', 'Invalid OP Stack unsigned transaction size')
      }
      const data = encodeFunctionData({
        abi: OP_STACK_L1_FEE_ABI,
        args: [BigInt(unsignedTxSize)]
      })
      const result = await request(
        'eth_call',
        [{ to: OP_STACK_GAS_PRICE_ORACLE, data }, 'latest'],
        signal
      )
      if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) {
        throw new EvmRpcError('invalid-response', 'Invalid OP Stack L1 fee response')
      }
      return decodeFunctionResult({
        abi: OP_STACK_L1_FEE_ABI,
        data: result as `0x${string}`
      }).toString()
    },
    broadcastRawTransaction: async (rawTransaction: string, signal?: AbortSignal) => {
      if (
        !/^0x(?:[0-9a-f]{2})+$/.test(rawTransaction) ||
        rawTransaction.length > 2 + 128 * 1024 * 2
      ) {
        throw new Error('Invalid signed EVM transaction')
      }
      return parseHash(
        await request('eth_sendRawTransaction', [rawTransaction], signal),
        'broadcast transaction hash'
      )
    },
    getTransactionReceipt: async (transactionHash: string, signal?: AbortSignal) => {
      const result = await request(
        'eth_getTransactionReceipt',
        [parseHash(transactionHash, 'transaction hash')],
        signal
      )
      if (result === null) return null
      if (!isRecord(result)) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM transaction receipt')
      }
      const status = parseQuantity(result.status, 'transaction receipt status')
      if (status !== 0n && status !== 1n) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM transaction receipt status')
      }
      const receiptHash = parseHash(result.transactionHash, 'receipt transaction hash')
      if (!Array.isArray(result.logs) || result.logs.length > 4_096) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM receipt logs')
      }
      const logs = result.logs.map((value: unknown): EvmReceiptLog => {
        if (
          !isRecord(value) ||
          typeof value.address !== 'string' ||
          !/^0x[0-9a-fA-F]{40}$/.test(value.address) ||
          !Array.isArray(value.topics) ||
          value.topics.length > 4 ||
          typeof value.data !== 'string' ||
          !/^0x(?:[0-9a-fA-F]{2})*$/.test(value.data) ||
          value.data.length > 2 + 128 * 1024 * 2 ||
          (value.transactionHash !== undefined &&
            parseHash(value.transactionHash, 'receipt log transaction hash') !== receiptHash)
        ) {
          throw new EvmRpcError('invalid-response', 'Invalid EVM receipt log')
        }
        return Object.freeze({
          address: value.address.toLowerCase(),
          topics: Object.freeze(
            value.topics.map((topic: unknown) => parseHash(topic, 'receipt log topic'))
          ),
          data: value.data.toLowerCase()
        })
      })
      return Object.freeze({
        transactionHash: receiptHash,
        blockHash: parseHash(result.blockHash, 'receipt block hash'),
        blockNumber: parseQuantity(result.blockNumber, 'receipt block number').toString(),
        status: status === 1n ? 'success' : 'failed',
        logs: Object.freeze(logs)
      })
    },
    getTransactionLocation,
    hasTransaction: async (transactionHash: string, signal?: AbortSignal) =>
      (await getTransactionLocation(transactionHash, signal)).status !== 'unknown',
    getFinalizedBlockNumber: async (signal?: AbortSignal) => {
      const result = await request('eth_getBlockByNumber', ['finalized', false], signal)
      if (!isRecord(result)) {
        throw new EvmRpcError('invalid-response', 'Invalid EVM finalized block response')
      }
      return parseQuantity(result.number, 'finalized block number').toString()
    }
  })
}
