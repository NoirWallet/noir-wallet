import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evmHistoryWorker } from '../src/index.ts'

const ADDRESS = `0x${'1'.repeat(40)}`
const CONTRACT = `0x${'2'.repeat(40)}`
const TRANSACTION_HASH = `0x${'a'.repeat(64)}`
const V1_HISTORY_URL = 'https://history.example/v1/history'

const BLOCKSCOUT_TRANSACTION = {
  hash: TRANSACTION_HASH,
  blockHash: `0x${'b'.repeat(64)}`,
  blockNumber: '100',
  timeStamp: '1700000000',
  from: ADDRESS,
  to: CONTRACT,
  value: '9007199254740993',
  gasPrice: '1',
  gasUsed: '21000',
  nonce: '1',
  isError: '1',
  txreceipt_status: '0',
  input: '0x'
}

function workerEnv() {
  return {
    ANKR_API_KEYS: 'test-key',
    ALLOWED_ORIGIN: '*',
    ANKR_BURST_RATE_LIMITER: { limit: async () => ({ success: true }) },
    HISTORY_RATE_LIMITER: { limit: async () => ({ success: true }) }
  }
}

function rpcResponse(result) {
  return Response.json({ jsonrpc: '2.0', id: 1, result })
}

function v1Init(params = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'transactions',
      chainIds: ['eip155:1'],
      address: ADDRESS,
      ...params
    })
  }
}

function v1Request(params = {}) {
  return new Request(V1_HISTORY_URL, v1Init(params))
}

test.describe('Blockscout history routing', () => {
  test('pins Blockscout pagination to the original head and never replays its cursor on Ankr', async context => {
    const env = { ...workerEnv(), BLOCKSCOUT_API_KEY: 'proapi_paging' }
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      assert.equal(init.redirect, 'manual')
      calls.push([String(input), new Headers(init.headers).get('authorization')])
      if (calls.length > 1) return new Response(null, { status: 503 })
      return Response.json({
        status: '1',
        message: 'OK',
        result: Array(200).fill(BLOCKSCOUT_TRANSACTION)
      })
    })
    const first = await evmHistoryWorker.fetch(v1Request({ fromBlock: 42 }), env)
    const { items, nextCursor } = await first.json()
    assert.equal(items.length, 200)
    assert.partialDeepStrictEqual(items[0], {
      valueRaw: '9007199254740993',
      failed: true,
      timestamp: 1700000000000
    })
    assert.ok(nextCursor)
    for (const cursor of ['b:1:100', 'b:2:-1', 'b:2:9007199254740992']) {
      assert.equal((await evmHistoryWorker.fetch(v1Request({ cursor }), env)).status, 400)
    }
    const second = await evmHistoryWorker.fetch(
      v1Request({ fromBlock: 42, cursor: nextCursor }),
      env
    )
    assert.equal(second.status, 502)
    assert.equal(calls.length, 2)
    for (const [index, [input, authorization]] of calls.entries()) {
      const url = new URL(input)
      assert.equal(url.origin + url.pathname, 'https://api.blockscout.com/v2/api')
      assert.equal(authorization, `Bearer ${env.BLOCKSCOUT_API_KEY}`)
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        module: 'account',
        action: 'txlist',
        chain_id: '1',
        address: ADDRESS,
        sort: 'desc',
        offset: '200',
        startblock: '42',
        page: String(index + 1),
        ...(index && { endblock: '100' })
      })
    }
  })

  test('keeps the last valid token page before low credits and preserves Ankr batches', async context => {
    const env = { ...workerEnv(), BLOCKSCOUT_API_KEY: 'proapi_credits' }
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input)
      if (url.hostname === 'rpc.ankr.com') {
        calls.push(JSON.parse(init.body).params.blockchain)
        return rpcResponse({ transfers: [] })
      }
      calls.push([
        url.searchParams.get('action'),
        url.searchParams.get('chain_id'),
        url.searchParams.get('offset')
      ])
      const token = {
        ...BLOCKSCOUT_TRANSACTION,
        contractAddress: CONTRACT,
        tokenSymbol: 'USDC',
        tokenDecimal: '6',
        transactionIndex: '9'
      }
      return Response.json(
        { status: '1', message: 'OK', result: [token, { ...token, tokenID: '2' }] },
        { headers: { 'x-credits-remaining': '10' } }
      )
    })
    const params = { kind: 'transfers', chainIds: ['eip155:10'] }
    await evmHistoryWorker.fetch(v1Request({ ...params, chainIds: ['eip155:1', 'eip155:10'] }), env)
    await evmHistoryWorker.fetch(v1Request({ ...params, chainIds: ['eip155:8453'] }), env)
    const response = await evmHistoryWorker.fetch(v1Request(params), env)
    assert.deepEqual(await response.json(), {
      version: 1,
      items: [
        {
          chainId: 'eip155:10',
          transactionHash: TRANSACTION_HASH,
          blockHeight: 100,
          from: ADDRESS,
          to: CONTRACT,
          contractAddress: CONTRACT,
          amountRaw: '9007199254740993',
          symbol: 'USDC',
          decimals: 6,
          timestamp: 1700000000000
        }
      ]
    })
    await evmHistoryWorker.fetch(v1Request(params), env)
    assert.deepEqual(calls, [
      ['eth', 'optimism'],
      ['base'],
      ['tokentx', '10', '2000'],
      ['optimism']
    ])
  })

  test('retries invalid first pages, honors Ankr cursors and cools down on throttling', async context => {
    const env = { ...workerEnv(), BLOCKSCOUT_API_KEY: 'proapi_fallback' }
    const responses = [
      Response.json({ status: '0', message: 'NOTOK', result: [] }),
      Response.json({
        status: '1',
        message: 'OK',
        result: [{ ...BLOCKSCOUT_TRANSACTION, from: CONTRACT }]
      }),
      new Response(null, { status: 429 })
    ]
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      if (new URL(input).hostname === 'api.blockscout.com') {
        calls.push('blockscout')
        return responses.shift()
      }
      const { pageToken } = JSON.parse(init.body).params
      calls.push(pageToken ?? 'ankr')
      return rpcResponse({ transactions: [], nextPageToken: pageToken ? undefined : 'next' })
    })
    const first = await evmHistoryWorker.fetch(v1Request(), env)
    const { nextCursor } = await first.json()
    await evmHistoryWorker.fetch(v1Request({ cursor: nextCursor }), env)
    for (let count = 0; count < 3; count++) {
      assert.equal((await evmHistoryWorker.fetch(v1Request(), env)).status, 200)
    }
    assert.deepEqual(calls, [
      'blockscout',
      'ankr',
      'next',
      'blockscout',
      'ankr',
      'blockscout',
      'ankr',
      'ankr'
    ])
  })

  test('does not start a paid fallback when the caller cancels Blockscout', async context => {
    const controller = new AbortController()
    const upstream = context.mock.method(globalThis, 'fetch', async () => {
      controller.abort()
      throw new Error('cancelled')
    })
    const request = new Request(V1_HISTORY_URL, { ...v1Init(), signal: controller.signal })
    const response = await evmHistoryWorker.fetch(request, {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_cancel'
    })
    assert.equal(response.status, 499)
    assert.equal(upstream.mock.callCount(), 1)
  })
})
