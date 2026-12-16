// The BSC nodes a task address trades through: reads, simulations and broadcasts over JSON-RPC.
// The caller supplies the fetch, and with it how long a node may take to answer.

import {
  EvmSimulationUnavailableError,
  EvmTradeRefusedError,
  type EvmCallPort,
  type EvmSimulatedCall
} from './trade.ts'

export interface TaskFundingEvmReceipt {
  readonly status: 'success' | 'failed'
  readonly blockNumber: number
  // gasUsed × effective gas price, in wei.
  readonly feeRaw: string
}

/** An address's transaction count and wei at the latest block. */
export interface EvmAccountState {
  readonly nonce: number
  readonly balance: string
}

/** What the nodes answer for a task address, besides the planner's own calls. */
export interface EvmJsonRpcReader extends EvmCallPort {
  // Wei at the latest block, or at the end of `blockNumber`.
  getBalance(address: string, blockNumber?: number): Promise<string>
  getNonce(address: string, block: 'latest' | 'pending'): Promise<number>
  // Every address's nonce and wei at the latest block, read in one request.
  getAccounts(addresses: readonly string[]): Promise<readonly EvmAccountState[]>
  getGasPrice(): Promise<string>
  getCode(address: string): Promise<string>
  getReceipt(hash: string): Promise<TaskFundingEvmReceipt | null>
  // Milliseconds.
  getBlockTimestamp(blockNumber: number): Promise<number>
  // Fails with EvmTransactionRejectedError when every node refused the transaction. Any other
  // failure leaves open whether a node took it.
  broadcast(rawTransaction: string): Promise<void>
}

/**
 * Posts one JSON-RPC body to a node. It gives up on a node that stalls, after EVM_NODE_TIMEOUT_MS
 * for instance, so the reader can ask the next node.
 */
export type EvmFetch = (
  url: string,
  init: Readonly<{ method: 'POST'; headers: Readonly<Record<string, string>>; body: string }>
) => Promise<Readonly<{ ok: boolean; json(): Promise<unknown> }>>

// ---- JSON-RPC reads -----------------------------------------------------------------------------

function hex(value: bigint | number): string {
  return `0x${BigInt(value).toString(16)}`
}

function readQuantity(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) {
    throw new Error(`${label} is invalid`)
  }
  return BigInt(value)
}

// A node answered the request with an error. Its message never quotes the node, since notices that
// carry it reach the workbench; what the node said is kept apart, only to tell its answers apart.
class EvmJsonRpcError extends Error {
  readonly code: number | null
  readonly nodeMessage: string

  constructor(method: string, code: number | null, nodeMessage: string) {
    super(`${method} failed`)
    this.name = 'EvmJsonRpcError'
    this.code = code
    this.nodeMessage = nodeMessage
  }
}

/**
 * Every node answered a transaction with a refusal. A node that holds a transaction answers that
 * it already knows it, so none of them holds this one or passes it on.
 */
export class EvmTransactionRejectedError extends Error {
  constructor() {
    super('No BSC node accepted the transaction')
    this.name = 'EvmTransactionRejectedError'
  }
}

// A node that could not serve a request, as opposed to one that answered it with an error: the
// request goes to the next node instead.
class EvmNodeUnavailableError extends Error {
  constructor(method: string) {
    super(`${method} failed: no BSC node could answer it`)
    this.name = 'EvmNodeUnavailableError'
  }
}

// JSON-RPC errors meaning the node cannot serve the request: no such method, over its limits, an
// internal failure, or no state yet for the block asked about.
const NODE_UNAVAILABLE_CODES: ReadonlySet<number> = new Set([-32601, -32005, -32603])
const NODE_BEHIND = /header not found|unknown block|missing trie node/i
// A node that failed is skipped for this long, so later requests do not wait on it first.
const NODE_COOLDOWN_MS = 60_000
// Longer than any read or simulation a trade makes takes, and short enough that a stalled node
// hands over to the next one while the trade is still worth making.
export const EVM_NODE_TIMEOUT_MS = 8_000
// Plans pin their reads a few blocks behind the head, so a head read this recently is as good.
const HEAD_REUSE_MS = 1_000
// Addresses read per JSON-RPC batch: two calls each, well under public nodes' batch caps.
const ACCOUNTS_PER_BATCH = 10
// What a node answers for a transaction it already holds, as another node passed it on.
const ALREADY_KNOWN = /already known|known transaction/i

// Gas each simulated call may use, as much as the wallet signs for any one call.
const SIMULATED_CALL_GAS = 3_000_000n
// With traceTransfers, eth_simulateV1 reports every native transfer as an ERC-20 Transfer log from
// this address.
const NATIVE_TRANSFER_LOG = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
// eth_simulateV1's error for a sender that cannot pay the value it sends.
const SIMULATION_INSUFFICIENT_FUNDS = -38014

function readSimulatedCall(value: unknown, sender: string): EvmSimulatedCall {
  if (typeof value !== 'object' || value === null) throw new Error('Simulated call is invalid')
  const record = value as Record<string, unknown>
  const { returnData } = record
  if (typeof returnData !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(returnData)) {
    throw new Error('Simulated call is invalid')
  }
  let nativeIn = 0n
  for (const log of Array.isArray(record.logs) ? record.logs : []) {
    const { address, topics, data } = (log ?? {}) as Record<string, unknown>
    if (
      typeof address === 'string' &&
      address.toLowerCase() === NATIVE_TRANSFER_LOG &&
      Array.isArray(topics) &&
      String(topics[0]).toLowerCase() === TRANSFER_TOPIC &&
      String(topics[2]).toLowerCase() === sender
    ) {
      nativeIn += readQuantity(data, 'Transfer amount')
    }
  }
  return Object.freeze({
    success: record.status === '0x1',
    returnData,
    gasUsed: readQuantity(record.gasUsed, 'Gas used'),
    nativeIn
  })
}

function readSimulation(
  result: unknown,
  from: string,
  callCounts: readonly number[]
): readonly (readonly EvmSimulatedCall[])[] {
  try {
    if (!Array.isArray(result) || result.length !== callCounts.length) {
      throw new Error('Simulation result is invalid')
    }
    const sender = `0x${from.toLowerCase().slice(2).padStart(64, '0')}`
    return result.map((block: unknown, index) => {
      const calls = (block as { calls?: unknown } | null)?.calls
      if (!Array.isArray(calls) || calls.length !== callCounts[index]) {
        throw new Error('Simulation result is invalid')
      }
      return calls.map(call => readSimulatedCall(call, sender))
    })
  } catch (error) {
    throw new EvmSimulationUnavailableError(
      error instanceof Error ? error.message : 'Simulation result is invalid'
    )
  }
}

/**
 * Settles when one node takes the transaction. When none does, it fails with
 * EvmTransactionRejectedError if every node answered with a refusal, and otherwise with the error of
 * a node that did not answer, which may have taken it.
 */
function firstAccepted(sends: readonly Promise<unknown>[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const errors: unknown[] = []
    sends.forEach(send => {
      send.then(
        () => resolve(),
        (error: unknown) => {
          errors.push(error)
          if (errors.length < sends.length) return
          reject(
            errors.find(item => !(item instanceof EvmJsonRpcError)) ??
              new EvmTransactionRejectedError()
          )
        }
      )
    })
  })
}

/**
 * JSON-RPC over the given nodes, in order: a request goes to the first node that can serve it, and
 * a node that could not is skipped for a minute. A transaction is sent to every node at once.
 */
export function createEvmJsonRpcReader(
  options: Readonly<{ rpcUrls: readonly string[]; fetchImpl: EvmFetch; now?: () => number }>
): EvmJsonRpcReader {
  if (options.rpcUrls.length === 0) throw new Error('No BSC node is configured')
  const { fetchImpl } = options
  const now = options.now ?? Date.now
  const coolingUntil = new Map<string, number>()
  let id = 0
  const post = async (url: string, label: string, body: unknown): Promise<unknown> => {
    let response: Awaited<ReturnType<EvmFetch>>
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body)
      })
    } catch (error) {
      if (error instanceof Error && 'retryable' in error && error.retryable === false) throw error
      throw new EvmNodeUnavailableError(label)
    }
    return response.ok ? await response.json().catch(() => null) : null
  }
  // A node's answer to one request: its result, or the error it answered with.
  const answer = (method: string, body: unknown): unknown => {
    if (typeof body !== 'object' || body === null) throw new EvmNodeUnavailableError(method)
    const record = body as { result?: unknown; error?: { code?: unknown; message?: unknown } }
    if (record.error) {
      const message = typeof record.error.message === 'string' ? record.error.message : ''
      const code = typeof record.error.code === 'number' ? record.error.code : null
      if ((code !== null && NODE_UNAVAILABLE_CODES.has(code)) || NODE_BEHIND.test(message)) {
        throw new EvmNodeUnavailableError(method)
      }
      throw new EvmJsonRpcError(method, code, message)
    }
    return record.result
  }
  const callOne = async (url: string, method: string, params: readonly unknown[]) => {
    id += 1
    return answer(method, await post(url, method, { jsonrpc: '2.0', id, method, params }))
  }
  // One JSON-RPC batch; the node may answer its requests in any order.
  const callBatch = async (
    url: string,
    calls: readonly (readonly [string, readonly unknown[]])[]
  ) => {
    const requests = calls.map(([method, params]) => ({ jsonrpc: '2.0', id: ++id, method, params }))
    const body = await post(url, 'batch request', requests)
    if (!Array.isArray(body)) throw new EvmNodeUnavailableError('batch request')
    const byId = new Map(
      body.map(item => [(item as { id?: unknown } | null)?.id, item as unknown] as const)
    )
    return requests.map(request => answer(request.method, byId.get(request.id)))
  }
  // Asks each node in turn until one can answer; a node that could not is set aside a minute.
  const onNodes = async <T>(ask: (url: string) => Promise<T>): Promise<T> => {
    const at = now()
    const ready = options.rpcUrls.filter(url => (coolingUntil.get(url) ?? 0) <= at)
    let unavailable: unknown = null
    // Every node set aside: try them all again rather than fail without asking.
    for (const url of ready.length > 0 ? ready : options.rpcUrls) {
      try {
        return await ask(url)
      } catch (error) {
        if (!(error instanceof EvmNodeUnavailableError)) throw error
        coolingUntil.set(url, now() + NODE_COOLDOWN_MS)
        unavailable = error
      }
    }
    throw unavailable
  }
  const call = (method: string, params: readonly unknown[]): Promise<unknown> =>
    onNodes(url => callOne(url, method, params))
  let head: Readonly<{ number: bigint; at: number }> | null = null
  return {
    blockNumber: async () => {
      if (head && now() - head.at < HEAD_REUSE_MS) return head.number
      const number = readQuantity(await call('eth_blockNumber', []), 'Block number')
      head = { number, at: now() }
      return number
    },
    getBalance: async (address, blockNumber) =>
      readQuantity(
        await call('eth_getBalance', [
          address,
          blockNumber === undefined ? 'latest' : hex(blockNumber)
        ]),
        'Balance'
      ).toString(),
    getNonce: async (address, block) =>
      Number(readQuantity(await call('eth_getTransactionCount', [address, block]), 'Nonce')),
    getAccounts: async addresses => {
      if (addresses.length === 0) return []
      // Public nodes cap a batch's size, so each request reads at most ACCOUNTS_PER_BATCH addresses.
      const chunks: (readonly string[])[] = []
      for (let start = 0; start < addresses.length; start += ACCOUNTS_PER_BATCH) {
        chunks.push(addresses.slice(start, start + ACCOUNTS_PER_BATCH))
      }
      const answers = (
        await Promise.all(
          chunks.map(chunk =>
            onNodes(url =>
              callBatch(
                url,
                chunk.flatMap(address => [
                  ['eth_getTransactionCount', [address, 'latest']] as const,
                  ['eth_getBalance', [address, 'latest']] as const
                ])
              )
            )
          )
        )
      ).flat()
      return addresses.map((_, index) =>
        Object.freeze({
          nonce: Number(readQuantity(answers[2 * index], 'Nonce')),
          balance: readQuantity(answers[2 * index + 1], 'Balance').toString()
        })
      )
    },
    getGasPrice: async () => readQuantity(await call('eth_gasPrice', []), 'Gas price').toString(),
    getCode: async address => {
      const code = await call('eth_getCode', [address, 'latest'])
      if (typeof code !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(code)) {
        throw new Error('Code is invalid')
      }
      return code
    },
    getReceipt: async hash => {
      const receipt = await call('eth_getTransactionReceipt', [hash])
      if (receipt === null) return null
      if (typeof receipt !== 'object') throw new Error('Receipt is invalid')
      const record = receipt as Record<string, unknown>
      const gasUsed = readQuantity(record.gasUsed, 'Gas used')
      const price = readQuantity(record.effectiveGasPrice, 'Effective gas price')
      const status = readQuantity(record.status, 'Receipt status')
      return Object.freeze({
        status: status === 1n ? ('success' as const) : ('failed' as const),
        blockNumber: Number(readQuantity(record.blockNumber, 'Block number')),
        feeRaw: (gasUsed * price).toString()
      })
    },
    getBlockTimestamp: async blockNumber => {
      const block = await call('eth_getBlockByNumber', [hex(blockNumber), false])
      if (typeof block !== 'object' || block === null) throw new Error('Block is unavailable')
      return Number(readQuantity((block as Record<string, unknown>).timestamp, 'Timestamp')) * 1_000
    },
    broadcast: async rawTransaction => {
      // Every node gets it at once, so it reaches block builders by the quickest path.
      const sends = options.rpcUrls.map(url =>
        callOne(url, 'eth_sendRawTransaction', [rawTransaction]).catch((error: unknown) => {
          if (error instanceof EvmJsonRpcError && ALREADY_KNOWN.test(error.nodeMessage)) {
            return null
          }
          throw error
        })
      )
      await firstAccepted(sends)
    },
    call: async (to, data, block) => {
      const result = await call('eth_call', [
        { to, data },
        block === undefined ? 'latest' : hex(block)
      ])
      if (typeof result !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(result)) {
        throw new Error('Call result is invalid')
      }
      return result
    },
    simulate: async ({ from, block, blocks }) => {
      let result: unknown
      try {
        result = await call('eth_simulateV1', [
          {
            blockStateCalls: blocks.map(calls => ({
              calls: calls.map(plan => ({
                from,
                to: plan.to,
                value: hex(BigInt(plan.value)),
                data: plan.data,
                gas: hex(SIMULATED_CALL_GAS)
              }))
            })),
            // No fees, so balances move only by what the calls themselves do.
            validation: false,
            traceTransfers: true
          },
          hex(block)
        ])
      } catch (error) {
        if (error instanceof EvmJsonRpcError && error.code === SIMULATION_INSUFFICIENT_FUNDS) {
          throw new EvmTradeRefusedError(
            'This task address does not hold enough BNB for the trade and its fee'
          )
        }
        throw new EvmSimulationUnavailableError(
          error instanceof Error ? error.message : 'eth_simulateV1 failed'
        )
      }
      return readSimulation(
        result,
        from,
        blocks.map(calls => calls.length)
      )
    },
    estimateGas: async ({ from, to, value, data }) => {
      let estimate: unknown
      try {
        estimate = await call('eth_estimateGas', [
          { from, to, value: hex(BigInt(value)), data },
          'latest'
        ])
      } catch (error) {
        // A node's answer is the call reverting; no answer means the node could not run it.
        if (error instanceof EvmNodeUnavailableError) {
          throw new EvmSimulationUnavailableError(error.message)
        }
        throw error
      }
      return readQuantity(estimate, 'Gas estimate').toString()
    }
  }
}
