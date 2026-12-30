import { test } from 'node:test'
import { expect } from '@playwright/test'

import { classifyTransportRequest } from '../../../../src/core/transport/route-policy.ts'
import { createStreamingFetch } from '../../../../src/lib/fetch/index.ts'
import {
  EvmRpcError,
  EvmSequentialSimulationRevertedError,
  createEvmRpcClient
} from '../../../../src/infrastructure/chains/evm/evm-rpc-client.ts'
import { FetchError } from '../../../../src/lib/fetch/errors.ts'

const ADDRESS = '0x1111111111111111111111111111111111111111'
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const ETHEREUM_RPC = { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' }
const APPROVAL_CALL = { from: ADDRESS, to: USDC, data: '0x095ea7b3', valueRaw: '0' }
const SWAP_CALL = { from: ADDRESS, to: ADDRESS, data: '0x1234', valueRaw: '0' }

function rpcResponse(request, body, init = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...body }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init
  })
}

function scriptedFetch(handlers, requests = []) {
  let index = 0
  return {
    requests,
    fetch: async (url, init) => {
      const request = JSON.parse(init.body)
      requests.push({ url, init, request })
      const handler = handlers[index]
      index += 1
      if (!handler) throw new Error('Unexpected request')
      return handler(request, init)
    }
  }
}

function simulationResponse({
  number = '0x2a',
  approvalReturnData = '0x',
  swap = { status: '0x1', gasUsed: '0x186a1' }
} = {}) {
  return { result: [{ number, calls: [{ status: '0x1', returnData: approvalReturnData }, swap] }] }
}

function sequentialSimulationClient(responses, config = ETHEREUM_RPC) {
  const { fetch, requests } = scriptedFetch(
    [{ result: '0x29' }, ...responses].map(body => request => {
      if (body instanceof Error) throw body
      return rpcResponse(request, body)
    })
  )
  const client = createEvmRpcClient(config, fetch)
  return { requests, estimate: () => client.estimateGasAfterCall(APPROVAL_CALL, SWAP_CALL) }
}

function expectRpcError(error, code) {
  expect(error).toBeInstanceOf(EvmRpcError)
  expect(error.code).toBe(code)
}

async function captureError(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected promise to reject')
}

test.describe('EVM RPC client', () => {
  test('validates the padded swap gas on the same state after simulating approval', async () => {
    const { estimate, requests } = sequentialSimulationClient([
      simulationResponse(),
      simulationResponse()
    ])
    const approval = { from: ADDRESS, to: USDC, data: '0x095ea7b3', value: '0x0' }
    const swap = { from: ADDRESS, to: ADDRESS, data: '0x1234', value: '0x0' }

    await expect(estimate()).resolves.toBe('120002')
    expect(requests.map(({ request }) => request)).toMatchObject([
      { method: 'eth_blockNumber', params: [] },
      {
        method: 'eth_simulateV1',
        params: [{ blockStateCalls: [{ calls: [approval, swap] }] }, '0x29']
      },
      {
        method: 'eth_simulateV1',
        params: [{ blockStateCalls: [{ calls: [approval, { ...swap, gas: '0x1d4c2' }] }] }, '0x29']
      }
    ])

    const swapError = { code: 3, message: 'execution reverted', data: '0xfb8f41b2' }
    const sequenceError = { code: 3, message: `execution reverted: ${ADDRESS}`, data: '0x08c379a0' }
    const minimumReturn = { code: 3, message: 'execution reverted: Min return not reached' }
    for (const [failedSimulation, cause, minimumReturnNotMet] of [
      [
        simulationResponse({ approvalReturnData: `0x${'0'.repeat(64)}` }),
        { status: '0x1', returnData: `0x${'0'.repeat(64)}` }
      ],
      [simulationResponse({ swap: { status: '0x0', error: swapError } }), swapError],
      [{ error: sequenceError }, sequenceError],
      [simulationResponse({ swap: { status: '0x0', error: minimumReturn } }), minimumReturn, true],
      [{ error: minimumReturn }, minimumReturn, true]
    ]) {
      const { estimate, requests } = sequentialSimulationClient([failedSimulation])
      const error = await captureError(estimate())
      expect(error).toBeInstanceOf(EvmSequentialSimulationRevertedError)
      expect(error.cause).toEqual(cause)
      expect(error.message.includes('slippage')).toBe(minimumReturnNotMet ?? false)
      if (cause === sequenceError) expect(JSON.stringify(error)).not.toContain(ADDRESS)
      expect(requests).toHaveLength(2)
    }
  })

  test('only returns a wider Ethereum swap gas limit after simulating it at the pinned block', async () => {
    const cappedRevert = simulationResponse({ swap: { status: '0x0' } })
    for (const [wideResponse, expected] of [
      [simulationResponse(), '240004'],
      [cappedRevert, null],
      [simulationResponse({ approvalReturnData: `0x${'0'.repeat(64)}` }), null],
      [simulationResponse({ number: '0x29' }), null],
      [simulationResponse({ swap: { status: '0x1', gasUsed: '0x3a985' } }), null]
    ]) {
      const { estimate, requests } = sequentialSimulationClient([
        simulationResponse(),
        cappedRevert,
        wideResponse
      ])

      await expect(estimate()).resolves.toBe(expected)
      expect(requests).toHaveLength(4)
      const [, { request: initial }, { request: capped }, { request: wide }] = requests
      expect(initial.params[1]).toBe('0x29')
      expect(capped.params[1]).toBe('0x29')
      expect(wide).toMatchObject({
        method: 'eth_simulateV1',
        params: [
          {
            blockStateCalls: [
              {
                calls: [
                  capped.params[0].blockStateCalls[0].calls[0],
                  { ...capped.params[0].blockStateCalls[0].calls[1], gas: '0x3a984' }
                ]
              }
            ]
          },
          '0x29'
        ]
      })
    }
  })

  test('Arbitrum includes Nitro posting gas after a successful wider replay of the pinned block', async () => {
    const success = simulationResponse({ swap: { status: '0x1', gasUsed: '0x521e' } })
    const postingGas = `0x${'b8'.padStart(64, '0')}${'0'.repeat(128)}`
    const { estimate, requests } = sequentialSimulationClient(
      [success, { result: postingGas }, simulationResponse({ swap: { status: '0x0' } }), success],
      { chainId: 'eip155:42161', rpcUrl: 'https://arbitrum.example' }
    )

    await expect(estimate()).resolves.toBe('50712')
    expect(requests.slice(1).map(({ request }) => request.params[1])).toEqual([
      '0x29',
      '0x29',
      '0x29',
      '0x29'
    ])
    const [, , { request: posting }, { request: capped }, { request: wide }] = requests
    expect(posting.method).toBe('eth_call')
    expect(posting.params[0]).toMatchObject({ to: '0x00000000000000000000000000000000000000c8' })
    expect(capped.params[0].blockStateCalls[0].calls[1].gas).toBe('0x62b0')
    expect(wide.params[0].blockStateCalls[0].calls[1].gas).toBe('0xc560')
  })

  test('protects both pinned swap simulations without routing contract metadata or retrying directly', async context => {
    const direct = []
    const tunneled = []
    const original = globalThis.fetch
    context.after(() => {
      globalThis.fetch = original
    })
    globalThis.fetch = createStreamingFetch(original, undefined, async (url, init, purpose) => {
      const decision = classifyTransportRequest({
        url,
        method: init.method,
        bodyText: init.body,
        purpose
      })
      if (decision.route === 'direct') return null
      return {
        timeoutMs: 60_000,
        submission: false,
        fetcher: async (_url, options) => {
          const request = JSON.parse(options.body)
          tunneled.push([request.method, request.params[1]])
          if (request.method === 'eth_call') throw FetchError.transport('unknown')
          return rpcResponse(request, simulationResponse())
        }
      }
    })
    const client = createEvmRpcClient(
      { chainId: 'eip155:42161', rpcUrl: 'https://arbitrum.example' },
      async (_url, init) => {
        const request = JSON.parse(init.body)
        direct.push(request.method)
        return rpcResponse(request, {
          result: request.method === 'eth_blockNumber' ? '0x29' : '0x'
        })
      }
    )
    await client.callContract(USDC, '0x95d89b41')
    await expect(client.estimateGasAfterCall(APPROVAL_CALL, SWAP_CALL)).rejects.toMatchObject({
      code: 'network-unavailable'
    })
    expect(tunneled).toEqual([
      ['eth_simulateV1', '0x29'],
      ['eth_call', '0x29']
    ])
    expect(direct).toEqual(['eth_call', 'eth_blockNumber'])
  })

  test('BNB requires a successful replay after a same-block capped revert', async () => {
    const revert = code => ({ status: '0x0', error: { code, message: 'execution reverted' } })
    const capped = revert(-3200)
    const wideRevert = revert(3)
    const sequenceError = { code: 3, message: 'execution reverted: ERC20: insufficient allowance' }
    for (const [wideResponse, cause] of [
      [simulationResponse(), null],
      [simulationResponse({ swap: wideRevert }), wideRevert.error],
      [simulationResponse({ number: '0x29' }), capped.error],
      [{ error: { code: -32601, message: 'Method not found' } }, capped.error],
      [FetchError.transport('unknown'), capped.error],
      [{ error: sequenceError }, sequenceError]
    ]) {
      const { estimate, requests } = sequentialSimulationClient(
        [simulationResponse(), simulationResponse({ swap: capped }), wideResponse],
        { chainId: 'eip155:56', rpcUrl: 'https://bnb.example' }
      )

      if (cause === null) {
        await expect(estimate()).resolves.toBe('240004')
      } else {
        const error = await captureError(estimate())
        expect(error).toBeInstanceOf(EvmSequentialSimulationRevertedError)
        expect(error.cause).toEqual(cause)
      }
      expect(requests.slice(1).map(({ request }) => request.params[1])).toEqual([
        '0x29',
        '0x29',
        '0x29'
      ])
      expect(requests[3].request.params[0].blockStateCalls[0].calls[1].gas).toBe('0x3a984')
    }
  })

  test('keeps arbitrary endpoint construction out of the product adapter surface', async () => {
    const productAdapter = await import('../../../../src/infrastructure/chains/evm/index.ts')

    expect(typeof productAdapter.createConfiguredEvmRpcClient).toBe('function')
    expect(productAdapter).not.toHaveProperty('createEvmRpcClient')
  })

  test('probes chain ID and reads native and ERC-20 balances with fixed methods', async () => {
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x1' }),
      request => rpcResponse(request, { result: '0xde0b6b3a7640000' }),
      request => rpcResponse(request, { result: `0x${'0'.repeat(61)}3e8` })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    await client.assertExpectedChain()
    await expect(client.getNativeBalance(ADDRESS)).resolves.toBe('1000000000000000000')
    await expect(client.getErc20Balance(USDC, ADDRESS)).resolves.toBe('1000')

    expect(transport.requests.map(item => item.request.method)).toEqual([
      'eth_chainId',
      'eth_getBalance',
      'eth_call'
    ])
    expect(transport.requests[1].request.params).toEqual([ADDRESS, 'latest'])
    expect(transport.requests[2].request.params).toEqual([
      {
        to: USDC,
        data: `0x70a08231${ADDRESS.slice(2).padStart(64, '0')}`
      },
      'latest'
    ])
    expect(transport.requests[0].init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer'
    })
  })

  test('forwards allowlisted dApp reads with positional or named params', async () => {
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x2a' }),
      request => rpcResponse(request, { result: '0x1234' })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    await expect(client.requestDAppRead('eth_blockNumber', [])).resolves.toBe('0x2a')
    await expect(client.requestDAppRead('eth_call', { to: ADDRESS, data: '0x' })).resolves.toBe(
      '0x1234'
    )
    expect(transport.requests.map(item => item.request)).toMatchObject([
      { method: 'eth_blockNumber', params: [] },
      { method: 'eth_call', params: { to: ADDRESS, data: '0x' } }
    ])
  })

  test('retains validated JSON-RPC errors for the EIP-1193 boundary', async () => {
    const original = { code: -32602, message: 'invalid block parameter', data: '0x1234' }
    const transport = scriptedFetch([request => rpcResponse(request, { error: original })])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    const error = await captureError(client.requestDAppRead('eth_getBalance', []))
    expect(error).toMatchObject({
      code: 'rpc-error',
      rpcCode: -32602,
      rpcMessage: 'invalid block parameter',
      rpcMethod: 'eth_getBalance'
    })
    expect(error.cause).toEqual(original)
  })

  test('reads contract code and fixed-call data without exposing arbitrary RPC methods', async () => {
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x6001600055' }),
      request => rpcResponse(request, { result: `0x${'0'.repeat(63)}6` })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    await expect(client.getCode(USDC)).resolves.toBe('0x6001600055')
    await expect(client.callContract(USDC, '0x313ce567')).resolves.toBe(`0x${'0'.repeat(63)}6`)
    expect(transport.requests.map(item => [item.request.method, item.request.params])).toEqual([
      ['eth_getCode', [USDC, 'latest']],
      ['eth_call', [{ to: USDC, data: '0x313ce567' }, 'latest']]
    ])
  })

  test('forwards only bounded dApp read calls and block tags', async () => {
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0xabcdef' }),
      request => rpcResponse(request, { result: '0x9' })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    await expect(
      client.call(
        {
          from: ADDRESS,
          to: USDC,
          valueRaw: '1',
          data: '0x12345678'
        },
        'latest'
      )
    ).resolves.toBe('0xabcdef')
    await expect(client.getTransactionCount(ADDRESS, 'latest')).resolves.toBe('9')

    expect(transport.requests.map(item => [item.request.method, item.request.params])).toEqual([
      [
        'eth_call',
        [
          {
            from: ADDRESS,
            to: USDC,
            value: '0x1',
            data: '0x12345678'
          },
          'latest'
        ]
      ],
      ['eth_getTransactionCount', [ADDRESS, 'latest']]
    ])
  })

  test('uses pending state and canonical quantities for transaction preflight', async () => {
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x2a' }),
      request => rpcResponse(request, { result: '0x' }),
      request => rpcResponse(request, { result: '0x5208' }),
      request => rpcResponse(request, { result: '0x3b9aca00' }),
      request =>
        rpcResponse(request, {
          result: { number: '0x10', baseFeePerGas: '0x77359400', ignored: 'bounded' }
        })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )
    const call = { from: ADDRESS, to: USDC, valueRaw: '0', data: '0xa9059cbb' }

    await expect(client.getPendingNonce(ADDRESS)).resolves.toBe('42')
    await expect(client.simulateCall(call)).resolves.toBe('0x')
    await expect(client.estimateGas(call)).resolves.toBe('21000')
    await expect(client.getMaximumPriorityFeePerGas()).resolves.toBe('1000000000')
    await expect(client.getLatestBlockFee()).resolves.toEqual({
      blockNumber: '16',
      baseFeePerGas: '2000000000'
    })

    expect(transport.requests.map(item => [item.request.method, item.request.params])).toEqual([
      ['eth_getTransactionCount', [ADDRESS, 'pending']],
      ['eth_call', [{ from: ADDRESS, to: USDC, value: '0x0', data: '0xa9059cbb' }, 'pending']],
      ['eth_estimateGas', [{ from: ADDRESS, to: USDC, value: '0x0', data: '0xa9059cbb' }]],
      ['eth_maxPriorityFeePerGas', []],
      ['eth_getBlockByNumber', ['latest', false]]
    ])
  })

  test('sends a sender balance override only when a Gas Station estimate requests it', async () => {
    const override = { address: ADDRESS, balanceRaw: '100000000000000000000' }
    const balance = { [ADDRESS]: { balance: '0x56bc75e2d63100000' } }
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x' }),
      request => rpcResponse(request, { result: '0x5208' }),
      request => rpcResponse(request, { result: '0x29' }),
      request => rpcResponse(request, simulationResponse()),
      request => rpcResponse(request, simulationResponse())
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )
    const call = { from: ADDRESS, to: USDC, valueRaw: '0', data: '0xa9059cbb' }

    await expect(client.simulateCall(call, undefined, override)).resolves.toBe('0x')
    await expect(client.estimateGas(call, undefined, override)).resolves.toBe('21000')
    await expect(
      client.estimateGasAfterCall(APPROVAL_CALL, SWAP_CALL, undefined, override)
    ).resolves.toBe('120002')

    expect(transport.requests.map(item => item.request)).toMatchObject([
      {
        method: 'eth_call',
        params: [
          { from: ADDRESS, to: USDC, value: '0x0', data: '0xa9059cbb' },
          'pending',
          balance
        ]
      },
      {
        method: 'eth_estimateGas',
        params: [{ from: ADDRESS, to: USDC, value: '0x0', data: '0xa9059cbb' }, 'latest', balance]
      },
      { method: 'eth_blockNumber', params: [] },
      {
        method: 'eth_simulateV1',
        params: [
          {
            blockStateCalls: [
              {
                calls: [
                  { from: ADDRESS, to: USDC, data: '0x095ea7b3', value: '0x0' },
                  { from: ADDRESS, to: ADDRESS, data: '0x1234', value: '0x0' }
                ],
                stateOverrides: balance
              }
            ]
          },
          '0x29'
        ]
      },
      {
        method: 'eth_simulateV1',
        params: [
          {
            blockStateCalls: [
              {
                calls: [
                  { from: ADDRESS, to: USDC, data: '0x095ea7b3', value: '0x0' },
                  { from: ADDRESS, to: ADDRESS, data: '0x1234', value: '0x0', gas: '0x1d4c2' }
                ],
                stateOverrides: balance
              }
            ]
          },
          '0x29'
        ]
      }
    ])
  })

  test('validates broadcast hashes, receipts, and finalized block evidence', async () => {
    const transactionHash = `0x${'a'.repeat(64)}`
    const blockHash = `0x${'b'.repeat(64)}`
    const transferLog = {
      address: USDC.toUpperCase().replace('0X', '0x'),
      topics: [`0x${'d'.repeat(64)}`],
      data: '0x0001',
      transactionHash
    }
    const transport = scriptedFetch([
      request =>
        rpcResponse(request, { result: transactionHash.toUpperCase().replace('0X', '0x') }),
      request =>
        rpcResponse(request, {
          result: {
            transactionHash,
            blockHash,
            blockNumber: '0x64',
            status: '0x1',
            logs: [transferLog]
          }
        }),
      request => rpcResponse(request, { result: null }),
      request =>
        rpcResponse(request, {
          result: {
            hash: transactionHash,
            nonce: '0x0',
            blockHash: null,
            blockNumber: null
          }
        }),
      request => rpcResponse(request, { result: null }),
      request =>
        rpcResponse(request, {
          result: {
            hash: transactionHash,
            blockHash,
            blockNumber: '0x64'
          }
        }),
      request => rpcResponse(request, { result: { number: '0x63' } })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    await expect(client.broadcastRawTransaction('0x02')).resolves.toBe(transactionHash)
    await expect(client.getTransactionReceipt(transactionHash)).resolves.toEqual({
      transactionHash,
      blockHash,
      blockNumber: '100',
      status: 'success',
      logs: [{ address: USDC, topics: transferLog.topics, data: transferLog.data }]
    })
    await expect(client.getTransactionReceipt(transactionHash)).resolves.toBeNull()
    await expect(client.hasTransaction(transactionHash)).resolves.toBe(true)
    await expect(client.hasTransaction(transactionHash)).resolves.toBe(false)
    await expect(client.getTransactionLocation(transactionHash)).resolves.toEqual({
      status: 'included',
      blockHash,
      blockNumber: '100'
    })
    await expect(client.getFinalizedBlockNumber()).resolves.toBe('99')
    expect(transport.requests.map(item => [item.request.method, item.request.params])).toEqual([
      ['eth_sendRawTransaction', ['0x02']],
      ['eth_getTransactionReceipt', [transactionHash]],
      ['eth_getTransactionReceipt', [transactionHash]],
      ['eth_getTransactionByHash', [transactionHash]],
      ['eth_getTransactionByHash', [transactionHash]],
      ['eth_getTransactionByHash', [transactionHash]],
      ['eth_getBlockByNumber', ['finalized', false]]
    ])
  })

  test('rejects a partially populated transaction inclusion', async () => {
    const transactionHash = `0x${'a'.repeat(64)}`
    const transport = scriptedFetch([
      request =>
        rpcResponse(request, {
          result: {
            hash: transactionHash,
            blockHash: `0x${'b'.repeat(64)}`,
            blockNumber: null
          }
        })
    ])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )

    expectRpcError(
      await captureError(client.getTransactionLocation(transactionHash)),
      'invalid-response'
    )
  })

  test('rejects the wrong chain and non-canonical quantities', async () => {
    const wrongChain = scriptedFetch([request => rpcResponse(request, { result: '0xaa36a7' })])
    const wrongChainClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      wrongChain.fetch
    )
    expectRpcError(await captureError(wrongChainClient.assertExpectedChain()), 'chain-mismatch')

    const malformed = scriptedFetch([request => rpcResponse(request, { result: '0x00' })])
    const malformedClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      malformed.fetch
    )
    expectRpcError(
      await captureError(malformedClient.getNativeBalance(ADDRESS)),
      'invalid-response'
    )
  })

  test('rejects malformed envelopes, oversized responses, and rate limits', async () => {
    const invalidEnvelope = scriptedFetch([
      request =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: '0x1', extra: 1 }))
    ])
    const invalidClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      invalidEnvelope.fetch
    )
    expectRpcError(await captureError(invalidClient.assertExpectedChain()), 'invalid-response')

    const oversized = scriptedFetch([
      request => rpcResponse(request, { result: `0x${'1'.repeat(2_000)}` })
    ])
    const oversizedClient = createEvmRpcClient(
      {
        chainId: 'eip155:1',
        rpcUrl: 'https://ethereum.example',
        maximumResponseBytes: 1_024
      },
      oversized.fetch
    )
    expectRpcError(await captureError(oversizedClient.assertExpectedChain()), 'invalid-response')

    const limited = scriptedFetch([() => new Response('', { status: 429 })])
    const limitedClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      limited.fetch
    )
    expectRpcError(await captureError(limitedClient.assertExpectedChain()), 'rate-limited')
  })

  test('distinguishes caller cancellation from timeout', async () => {
    const waitForAbort = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
    const controller = new AbortController()
    const cancelledClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      waitForAbort
    )
    const pending = cancelledClient.assertExpectedChain(controller.signal)
    controller.abort()
    expectRpcError(await captureError(pending), 'cancelled')

    const timeoutClient = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example', timeoutMs: 1 },
      waitForAbort
    )
    expectRpcError(await captureError(timeoutClient.assertExpectedChain()), 'timeout')
  })

  test('preserves the original transport exception on a swap simulation network failure', async () => {
    const original = new TypeError('Failed to fetch')
    const transport = scriptedFetch([
      request => rpcResponse(request, { result: '0x2a' }),
      () => {
        throw original
      }
    ])
    const client = createEvmRpcClient(ETHEREUM_RPC, transport.fetch)

    const error = await captureError(client.estimateGasAfterCall(APPROVAL_CALL, SWAP_CALL))
    expectRpcError(error, 'network-unavailable')
    expect(error.cause).toBe(original)
  })

  test('rejects untrusted endpoint shapes and invalid public inputs', async () => {
    expect(() =>
      createEvmRpcClient({ chainId: 'eip155:1', rpcUrl: 'http://ethereum.example' })
    ).toThrow(/credential-free HTTPS/)
    expect(() =>
      createEvmRpcClient({ chainId: 'eip155:1', rpcUrl: 'https://ethereum.example?token=secret' })
    ).toThrow(/credential-free HTTPS/)
    expect(() =>
      createEvmRpcClient({ chainId: 'bip122:abc', rpcUrl: 'https://ethereum.example' })
    ).toThrow(/Invalid EVM chain ID/)

    const transport = scriptedFetch([])
    const client = createEvmRpcClient(
      { chainId: 'eip155:1', rpcUrl: 'https://ethereum.example' },
      transport.fetch
    )
    await expect(client.getNativeBalance('0x1234')).rejects.toThrow(/Invalid EVM address/)
    expect(transport.requests).toEqual([])
  })
})
