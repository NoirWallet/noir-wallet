import type { EvmDAppReadMethod } from '@/core/dapp/eip1193'
import type { RpcEndpointOption } from '@/config/rpc-endpoints'
import { FetchError } from '@/lib/fetch'
import { keccak256, type Hex } from 'viem'
import { broadcastTransaction } from '../transaction-broadcast'
import { broadcastSignedEvmTransaction } from './evm-transaction-observer'
import {
  createEvmRpcClient,
  EvmRpcError,
  type EvmBalanceRpc,
  type EvmBroadcastRpc,
  type EvmContractRpc,
  type EvmDAppReadRpc,
  type EvmDAppRpcCall,
  type EvmLatestBlockFee,
  type EvmNonceQueueEndpointSelector,
  type EvmNonceQueueRpc,
  type EvmRpcBlockTag,
  type EvmRpcCall,
  type EvmSenderBalanceOverride,
  type EvmSequentialSimulationRpc,
  type EvmTransactionLocation,
  type EvmTransactionReceipt,
  type EvmTransactionRpc
} from './evm-rpc-client'

type EvmRpc = EvmBalanceRpc &
  EvmContractRpc &
  EvmTransactionRpc &
  EvmBroadcastRpc &
  EvmDAppReadRpc &
  EvmSequentialSimulationRpc

export interface EvmRpcFailoverClientConfig {
  readonly chainId: string
  readonly endpoints: readonly RpcEndpointOption[] | (() => readonly RpcEndpointOption[])
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

interface EndpointState {
  readonly key: string
  readonly url: string
  readonly client: EvmRpc
  attested: boolean
}

function parseEndpoints(
  config: EvmRpcFailoverClientConfig,
  fetchImplementation: typeof fetch | undefined,
  previous: ReadonlyMap<string, EndpointState>
): EndpointState[] {
  const options = typeof config.endpoints === 'function' ? config.endpoints() : config.endpoints
  if (!Array.isArray(options) || options.length < 1 || options.length > 5) {
    throw new Error('EVM RPC failover requires one to five endpoints')
  }
  const ids = new Set<string>()
  const urls = new Set<string>()
  return options.map(endpoint => {
    if (
      typeof endpoint !== 'object' ||
      endpoint === null ||
      typeof endpoint.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(endpoint.id) ||
      ids.has(endpoint.id)
    ) {
      throw new Error('Invalid EVM RPC endpoint ID')
    }
    if (typeof endpoint.label !== 'string' || endpoint.label.trim().length === 0) {
      throw new Error('Invalid EVM RPC endpoint label')
    }
    ids.add(endpoint.id)
    const normalizedUrl = new URL(endpoint.url).toString()
    if (urls.has(normalizedUrl)) throw new Error('Duplicate EVM RPC endpoint URL')
    urls.add(normalizedUrl)
    const key = `${endpoint.id}\0${normalizedUrl}`
    const existing = previous.get(key)
    if (existing) return existing
    return {
      key,
      url: normalizedUrl,
      client: createEvmRpcClient(
        {
          chainId: config.chainId,
          rpcUrl: endpoint.url,
          ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
          ...(config.maximumResponseBytes === undefined
            ? {}
            : { maximumResponseBytes: config.maximumResponseBytes })
        },
        fetchImplementation
      ),
      attested: false
    }
  })
}

function isRetryableEndpointFailure(error: unknown): error is EvmRpcError {
  return (
    error instanceof EvmRpcError &&
    (error.code === 'timeout' ||
      error.code === 'network-unavailable' ||
      error.code === 'rate-limited' ||
      error.code === 'unauthorized' ||
      error.code === 'invalid-response' ||
      error.code === 'chain-mismatch')
  )
}

export function createEvmRpcFailoverClient(
  config: EvmRpcFailoverClientConfig,
  fetchImplementation?: typeof fetch
): EvmRpc & EvmNonceQueueEndpointSelector {
  let endpointStates = parseEndpoints(config, fetchImplementation, new Map())
  let activeKey = endpointStates[0].key

  const snapshotEndpoints = (): readonly EndpointState[] => {
    if (typeof config.endpoints === 'function') {
      const previous = new Map(endpointStates.map(state => [state.key, state]))
      endpointStates = parseEndpoints(config, fetchImplementation, previous)
    }
    const index = endpointStates.findIndex(state => state.key === activeKey)
    return index > 0
      ? [...endpointStates.slice(index), ...endpointStates.slice(0, index)]
      : endpointStates
  }

  const ensureAttested = async (state: EndpointState, signal?: AbortSignal) => {
    if (state.attested) return
    await state.client.assertExpectedChain(signal)
    state.attested = true
  }

  const run = async <T>(
    operation: (state: EndpointState) => Promise<T>,
    signal?: AbortSignal,
    attest = true,
    retryUnsupportedMethod = false
  ): Promise<T> => {
    if (signal?.aborted) throw new EvmRpcError('cancelled', 'EVM RPC request was cancelled')
    let lastRetryableError: EvmRpcError | undefined
    for (const state of snapshotEndpoints()) {
      try {
        if (attest) await ensureAttested(state, signal)
        const result = await operation(state)
        activeKey = state.key
        return result
      } catch (error) {
        if (!FetchError.canRetry(error)) throw error
        if (retryUnsupportedMethod && error instanceof EvmRpcError && error.rpcCode === -32601) {
          lastRetryableError = error
          continue
        }
        if (!isRetryableEndpointFailure(error)) throw error
        state.attested = false
        lastRetryableError = error
      }
    }
    throw (
      lastRetryableError ??
      new EvmRpcError('network-unavailable', 'All EVM RPC endpoints are unavailable')
    )
  }

  return Object.freeze({
    withNonceQueueEndpoint: <Result>(
      operation: (rpc: EvmNonceQueueRpc) => Promise<Result>,
      signal?: AbortSignal
    ) => run(state => operation(state.client), signal),
    assertExpectedChain: async (signal?: AbortSignal) => {
      await run(
        async state => {
          await state.client.assertExpectedChain(signal)
          state.attested = true
        },
        signal,
        false
      )
    },
    requestDAppRead: (
      method: EvmDAppReadMethod,
      params: readonly unknown[] | Readonly<Record<string, unknown>>,
      signal?: AbortSignal,
      purpose?: 'history'
    ) => run(state => state.client.requestDAppRead(method, params, signal, purpose), signal),
    getNativeBalance: (address: string, signal?: AbortSignal) =>
      run(state => state.client.getNativeBalance(address, signal), signal),
    getErc20Balance: (contract: string, address: string, signal?: AbortSignal) =>
      run(state => state.client.getErc20Balance(contract, address, signal), signal),
    getCode: (address: string, signal?: AbortSignal, purpose?: 'metadata') =>
      run(state => state.client.getCode(address, signal, purpose), signal),
    callContract: (address: string, data: string, signal?: AbortSignal) =>
      run(state => state.client.callContract(address, data, signal), signal),
    call: (
      call: EvmDAppRpcCall,
      blockTag: EvmRpcBlockTag,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => run(state => state.client.call(call, blockTag, signal, stateOverride), signal),
    getTransactionCount: (address: string, blockTag: EvmRpcBlockTag, signal?: AbortSignal) =>
      run(state => state.client.getTransactionCount(address, blockTag, signal), signal),
    getPendingNonce: (address: string, signal?: AbortSignal) =>
      run(state => state.client.getPendingNonce(address, signal), signal),
    simulateCall: (
      call: EvmRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => run(state => state.client.simulateCall(call, signal, stateOverride), signal),
    estimateGas: (
      call: EvmDAppRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) => run(state => state.client.estimateGas(call, signal, stateOverride), signal),
    estimateGasAfterCall: (
      preceding: EvmRpcCall,
      transaction: EvmRpcCall,
      signal?: AbortSignal,
      stateOverride?: EvmSenderBalanceOverride
    ) =>
      run(
        state => state.client.estimateGasAfterCall(preceding, transaction, signal, stateOverride),
        signal,
        true,
        true
      ),
    getMaximumPriorityFeePerGas: (signal?: AbortSignal) =>
      run(state => state.client.getMaximumPriorityFeePerGas(signal), signal),
    getGasPrice: (signal?: AbortSignal) => run(state => state.client.getGasPrice(signal), signal),
    getOpStackL1FeeUpperBound: (unsignedTxSize: number, signal?: AbortSignal) =>
      run(state => {
        if (!state.client.getOpStackL1FeeUpperBound) {
          throw new EvmRpcError('invalid-response', 'OP Stack L1 fee estimation is unavailable')
        }
        return state.client.getOpStackL1FeeUpperBound(unsignedTxSize, signal)
      }, signal),
    getLatestBlockFee: (signal?: AbortSignal): Promise<EvmLatestBlockFee> =>
      run(state => state.client.getLatestBlockFee(signal), signal),
    broadcastRawTransaction: async (rawTransaction: string, signal?: AbortSignal) => {
      const expectedTransactionHash = keccak256(rawTransaction as Hex)
      const accepted = await broadcastTransaction(
        snapshotEndpoints(),
        async (state, attempt) => {
          try {
            await ensureAttested(state, attempt)
            attempt.throwIfAborted()
            await broadcastSignedEvmTransaction({
              rawTransaction,
              expectedTransactionHash,
              rpc: state.client,
              signal: attempt
            })
            return state
          } catch (error) {
            if (!attempt.aborted && FetchError.canRetry(error) && isRetryableEndpointFailure(error))
              state.attested = false
            throw error
          }
        },
        {
          signal,
          url: state => state.url,
          isRejection: error => error instanceof EvmRpcError && error.code === 'rpc-error'
        }
      )
      activeKey = accepted.key
      return expectedTransactionHash
    },
    getTransactionReceipt: (
      transactionHash: string,
      signal?: AbortSignal
    ): Promise<EvmTransactionReceipt | null> =>
      run(state => state.client.getTransactionReceipt(transactionHash, signal), signal),
    getTransactionLocation: (
      transactionHash: string,
      signal?: AbortSignal
    ): Promise<EvmTransactionLocation> =>
      run(state => state.client.getTransactionLocation(transactionHash, signal), signal),
    hasTransaction: (transactionHash: string, signal?: AbortSignal) =>
      run(state => state.client.hasTransaction(transactionHash, signal), signal),
    getFinalizedBlockNumber: (signal?: AbortSignal) =>
      run(state => state.client.getFinalizedBlockNumber(signal), signal)
  })
}
