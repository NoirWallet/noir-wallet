import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evmHistoryWorker } from '../src/index.ts'

const ADDRESS = `0x${'1'.repeat(40)}`
const CONTRACT = `0x${'2'.repeat(40)}`
const TRANSACTION_HASH = `0x${'a'.repeat(64)}`
const V1_HISTORY_URL = 'https://history.example/v1/history'
const QUICKNODE = {
  QUICKNODE_ENDPOINT_NAME: 'test-endpoint',
  QUICKNODE_AUTH_TOKEN: 'test-only-auth-token'
}

const EXPLORER_TRANSACTION = {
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

test.describe('Explorer history routing', () => {
  test('keeps QuickNode transfer pages separate from ordinary transactions and rejects unrelated accounts', async context => {
    const env = { ...workerEnv(), ...QUICKNODE }
    const params = { chainIds: ['eip155:56'], fromBlock: 42, kind: 'transfers' }
    const row = {
      network: 'bsc',
      type: 'fungible',
      tx: { hash: TRANSACTION_HASH },
      block: { height: 100, timestamp: '2023-11-14T22:13:20Z' },
      from: CONTRACT,
      to: ADDRESS,
      amount: { raw: '9007199254740993', decimals: 6 },
      asset: { address: CONTRACT, standard: null, symbol: 'USD' },
      position: { logIndex: 7 }
    }
    const ankr = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const { method, params } = JSON.parse(init.body)
      if (new URL(input).hostname === 'rpc.ankr.com') {
        ankr.push(method)
        return rpcResponse({ transactions: [] })
      }
      assert.equal(input, 'https://test-endpoint.bsc.quiknode.pro/')
      assert.equal(new Headers(init.headers).get('x-token'), QUICKNODE.QUICKNODE_AUTH_TOKEN)
      assert.equal(method, 'qn_getAssetTransfers')
      assert.deepEqual(params.accounts, [ADDRESS])
      assert.deepEqual(params.filter, { types: ['fungible'], blocks: { gte: 42 } })
      if (params.cursor === 'next') {
        return rpcResponse({ data: [{ ...row, to: CONTRACT }], page: { cursor: null } })
      }
      return rpcResponse({ data: [row], page: { cursor: 'next' } })
    })
    const first = await evmHistoryWorker.fetch(v1Request(params), env)
    const { items, nextCursor } = await first.json()
    assert.deepEqual(items, [
      {
        chainId: 'eip155:56',
        transactionHash: TRANSACTION_HASH,
        blockHeight: 100,
        timestamp: 1700000000000,
        from: CONTRACT,
        to: ADDRESS,
        contractAddress: CONTRACT,
        amountRaw: row.amount.raw,
        logIndex: 7,
        symbol: 'USD',
        decimals: 6
      }
    ])
    assert.ok(nextCursor)
    const next = await evmHistoryWorker.fetch(v1Request({ ...params, cursor: nextCursor }), env)
    assert.equal(next.status, 502)
    const native = await evmHistoryWorker.fetch(v1Request({ chainIds: params.chainIds }), env)
    assert.equal(native.status, 200)
    assert.deepEqual(ankr, ['ankr_getTransactionsByAddress'])
  })

  test('only batches failed transfer networks when QuickNode is throttled on one chain', async context => {
    const env = { ...workerEnv(), ...QUICKNODE, QUICKNODE_ENDPOINT_NAME: 'limited-endpoint' }
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const host = new URL(input).hostname
      if (host === 'rpc.ankr.com') {
        calls.push(JSON.parse(init.body).params.blockchain)
        return rpcResponse({ transfers: [] })
      }
      calls.push(host)
      if (host === 'limited-endpoint.bsc.quiknode.pro') return new Response(null, { status: 429 })
      return rpcResponse({ data: [], page: { cursor: null } })
    })
    const params = { kind: 'transfers', chainIds: ['eip155:56', 'eip155:8453'] }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await evmHistoryWorker.fetch(v1Request(params), env)
      assert.deepEqual(await response.json(), { version: 1, items: [] })
    }
    assert.deepEqual(calls, [
      'limited-endpoint.bsc.quiknode.pro',
      'limited-endpoint.base-mainnet.quiknode.pro',
      ['bsc'],
      'limited-endpoint.base-mainnet.quiknode.pro',
      ['bsc']
    ])
  })

  test('serves configured chains without Ankr and distinguishes unavailable chains from empty history', async context => {
    const env = {
      ...workerEnv(),
      ...QUICKNODE,
      ANKR_API_KEYS: undefined,
      BLOCKSCOUT_API_KEY: 'proapi_independent',
      ETHERSCAN_API_KEY: 'I'.repeat(34)
    }
    const upstream = context.mock.method(globalThis, 'fetch', async () =>
      Response.json({ status: '0', message: 'No transactions found', result: [] })
    )
    const capabilities = await evmHistoryWorker.fetch(
      new Request(`${V1_HISTORY_URL}/capabilities`),
      env
    )
    const { chainIds } = await capabilities.json()
    assert.ok(chainIds.includes('eip155:1') && chainIds.includes('eip155:137'))
    assert.equal(new Set(chainIds).size, chainIds.length)
    assert.ok(!chainIds.includes('eip155:8453'))
    assert.equal(
      (await evmHistoryWorker.fetch(new Request('https://history.example/health'), env)).status,
      200
    )
    const balances = new Request(
      `https://history.example/balances?address=${ADDRESS}&chainIds=1,56`
    )
    assert.equal((await evmHistoryWorker.fetch(balances, env)).status, 503)
    assert.equal(
      (await evmHistoryWorker.fetch(v1Request({ chainIds: ['eip155:8453'] }), env)).status,
      503
    )
    assert.equal(
      (await evmHistoryWorker.fetch(v1Request({ chainIds: ['eip155:1', 'eip155:99999'] }), env))
        .status,
      400
    )
    assert.equal(upstream.mock.callCount(), 0)
    const response = await evmHistoryWorker.fetch(
      v1Request({ chainIds: ['eip155:1', 'eip155:137', 'eip155:8453'] }),
      { ...env, ANKR_API_KEYS: 'bad key' }
    )
    assert.deepEqual(await response.json(), {
      version: 1,
      items: [],
      failedChainIds: ['eip155:8453']
    })
    assert.equal(upstream.mock.callCount(), 2)
  })

  test('keeps complete Blockscout balances and batches only damaged and uncovered chains', async context => {
    const env = { ...workerEnv(), BLOCKSCOUT_API_KEY: 'proapi_discovery' }
    const request = (chains = '1,42161,10') =>
      new Request(`https://history.example/balances?address=${ADDRESS}&chainIds=${chains}`)
    const token = {
      type: 'ERC-20',
      balance: '9007199254740993',
      contractAddress: CONTRACT,
      decimals: '6',
      symbol: 'USD',
      name: 'Dollar'
    }
    const batches = []
    let damaged = false
    let blockchain = 'arbitrum'
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input)
      if (url.hostname === 'rpc.ankr.com') {
        batches.push(JSON.parse(init.body).params.blockchain)
        return rpcResponse({
          assets: [
            {
              blockchain,
              contractAddress: CONTRACT,
              balanceRawInteger: '42',
              tokenDecimals: 6,
              tokenName: token.name,
              tokenSymbol: token.symbol,
              tokenType: 'ERC20'
            }
          ],
          nextPageToken: 'next'
        })
      }
      assert.equal(url.searchParams.get('action'), 'tokenlist')
      assert.equal(url.searchParams.get('address'), ADDRESS)
      if (url.searchParams.get('chain_id') === '1') {
        return Response.json({
          status: '1',
          message: 'OK',
          result: [
            token,
            { ...token, contractAddress: ADDRESS, symbol: 'X'.repeat(33) },
            { type: 'ERC-721' }
          ]
        })
      }
      return Response.json(
        damaged && url.searchParams.get('chain_id') === '42161'
          ? { status: '1', message: 'OK', result: [{ ...token, chainId: '1' }] }
          : { status: '0', message: 'No tokens found', result: [] }
      )
    })
    const response = await evmHistoryWorker.fetch(request(), { ...env, ANKR_API_KEYS: undefined })
    const ethereum = {
      chainId: 'eip155:1',
      contractAddress: CONTRACT,
      balanceRawInteger: token.balance,
      metadata: { name: 'Dollar', symbol: 'USD', decimals: 6 }
    }
    assert.deepEqual(await response.json(), { version: 1, partial: false, assets: [ethereum] })
    damaged = true
    const mixed = await evmHistoryWorker.fetch(request('1,8453,42161,10'), env)
    assert.deepEqual(batches, [['base', 'arbitrum']])
    assert.deepEqual(await mixed.json(), {
      version: 1,
      partial: true,
      assets: [ethereum, { ...ethereum, chainId: 'eip155:42161', balanceRawInteger: '42' }]
    })
    blockchain = 'optimism'
    assert.equal((await evmHistoryWorker.fetch(request(), env)).status, 502)
    assert.deepEqual(batches[1], ['arbitrum'])
  })

  test('prefers explorers and resumes only unfinished chains at the same page size and head', async context => {
    const pages = new Map()
    globalThis.caches = {
      open: async () => ({
        put: (key, response) => pages.set(key, response),
        match: key => pages.get(key)?.clone()
      })
    }
    context.after(() => {
      delete globalThis.caches
    })
    const env = {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_split',
      ETHERSCAN_API_KEY: 'S'.repeat(34)
    }
    const params = { chainIds: ['eip155:1', 'eip155:137'], fromBlock: 42 }
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input)
      if (url.hostname === 'rpc.ankr.com') {
        calls.push(JSON.parse(init.body).params.blockchain)
        return new Response(null, { status: 503 })
      }
      const query = url.searchParams
      calls.push([
        url.hostname,
        query.get('startblock'),
        query.get('offset'),
        query.get('page'),
        query.get('endblock')
      ])
      const result = query.has('chainid')
        ? [{ ...EXPLORER_TRANSACTION, timeStamp: '1700000001' }]
        : query.has('endblock')
          ? []
          : Array(100).fill(EXPLORER_TRANSACTION)
      return Response.json({ status: '1', message: 'OK', result })
    })
    const first = await evmHistoryWorker.fetch(v1Request(params), env)
    const { items, nextCursor } = await first.json()
    assert.equal(items.length, 101)
    assert.equal(items[0].chainId, 'eip155:137')
    assert.ok(items.slice(1).every(item => item.chainId === 'eip155:1'))
    assert.ok(nextCursor)
    const mismatch = v1Request({ chainIds: ['eip155:1', 'eip155:10'], cursor: nextCursor })
    assert.equal((await evmHistoryWorker.fetch(mismatch, env)).status, 410)
    const next = await evmHistoryWorker.fetch(v1Request({ ...params, cursor: nextCursor }), env)
    assert.deepEqual(await next.json(), { version: 1, items: [] })
    assert.deepEqual(calls, [
      ['api.blockscout.com', '42', '100', '1', null],
      ['api.etherscan.io', '42', '100', '1', null],
      ['api.blockscout.com', '42', '100', '2', '100']
    ])
  })

  test('keeps successful chains on an explorer failure and rejects a total outage', async context => {
    const env = {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_outage',
      ETHERSCAN_API_KEY: 'O'.repeat(34)
    }
    const params = { chainIds: ['eip155:10', 'eip155:137'] }
    let available = true
    context.mock.method(globalThis, 'fetch', async input => {
      if (available && new URL(input).hostname === 'api.etherscan.io') {
        return Response.json({ status: '1', message: 'OK', result: [EXPLORER_TRANSACTION] })
      }
      return new Response(null, { status: 503 })
    })
    const response = await evmHistoryWorker.fetch(v1Request(params), env)
    const { items, failedChainIds } = await response.json()
    assert.deepEqual(
      items.map(item => item.chainId),
      ['eip155:137']
    )
    assert.deepEqual(failedChainIds, ['eip155:10'])
    available = false
    assert.equal((await evmHistoryWorker.fetch(v1Request(params), env)).status, 502)
  })

  test('keeps every unindexed transfer and pins Polygon pages to Etherscan at its actual page limit', async context => {
    const env = {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_polygon',
      ETHERSCAN_API_KEY: 'P'.repeat(34)
    }
    const params = { kind: 'transfers', chainIds: ['eip155:137'], fromBlock: 42 }
    const token = { ...EXPLORER_TRANSACTION, contractAddress: CONTRACT, transactionIndex: '5' }
    const calls = []
    context.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input)
      calls.push([
        url.origin + url.pathname,
        url.searchParams.get('page'),
        url.searchParams.get('endblock')
      ])
      assert.equal(init.redirect, 'manual')
      assert.equal(url.searchParams.get('chainid'), '137')
      assert.equal(url.searchParams.get('apikey'), env.ETHERSCAN_API_KEY)
      assert.equal(url.searchParams.get('action'), 'tokentx')
      assert.equal(url.searchParams.get('offset'), '1000')
      assert.equal(url.searchParams.get('startblock'), '42')
      if (calls.length === 2) return new Response(null, { status: 503 })
      return Response.json({ status: '1', message: 'OK', result: Array(1000).fill(token) })
    })
    const first = await evmHistoryWorker.fetch(v1Request(params), env)
    const { items, nextCursor } = await first.json()
    assert.equal(items.length, 1000)
    assert.ok(items.every(item => item.amountRaw === token.value && !('logIndex' in item)))
    assert.equal(nextCursor, 'e:2:100')
    const next = await evmHistoryWorker.fetch(v1Request({ ...params, cursor: nextCursor }), env)
    assert.equal(next.status, 502)
    assert.deepEqual(calls, [
      ['https://api.etherscan.io/v2/api', '1', null],
      ['https://api.etherscan.io/v2/api', '2', '100']
    ])
  })

  test('falls back through both explorers and bypasses an exhausted Etherscan key without disabling Blockscout', async context => {
    const env = {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_shared',
      ETHERSCAN_API_KEY: 'E'.repeat(34)
    }
    const calls = []
    context.mock.method(globalThis, 'fetch', async input => {
      const url = new URL(input)
      calls.push(url.hostname)
      if (url.hostname === 'rpc.ankr.com') return rpcResponse({ transactions: [] })
      if (url.hostname === 'api.blockscout.com') return new Response(null, { status: 503 })
      if (url.searchParams.get('chainid') === '42161') {
        return Response.json({ status: '1', message: 'OK', result: [EXPLORER_TRANSACTION] })
      }
      return Response.json({ status: '0', message: 'NOTOK', result: 'Max daily limit reached' })
    })
    const arbitrum = await evmHistoryWorker.fetch(v1Request({ chainIds: ['eip155:42161'] }), env)
    assert.equal((await arbitrum.json()).items[0].chainId, 'eip155:42161')
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await evmHistoryWorker.fetch(v1Request(), env)
      assert.deepEqual(await response.json(), { version: 1, items: [] })
    }
    assert.deepEqual(calls, [
      'api.blockscout.com',
      'api.etherscan.io',
      'api.blockscout.com',
      'api.etherscan.io',
      'rpc.ankr.com',
      'api.blockscout.com',
      'rpc.ankr.com'
    ])
  })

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
        result: Array(200).fill(EXPLORER_TRANSACTION)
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

  test('batches only uncovered chains and keeps the last valid token page before low credits', async context => {
    const env = {
      ...workerEnv(),
      BLOCKSCOUT_API_KEY: 'proapi_credits',
      ETHERSCAN_API_KEY: 'B'.repeat(34)
    }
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
        ...EXPLORER_TRANSACTION,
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
    const response = await evmHistoryWorker.fetch(
      v1Request({ ...params, chainIds: ['eip155:56', 'eip155:10', 'eip155:8453'] }),
      env
    )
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
    assert.deepEqual(calls, [['tokentx', '10', '667'], ['bsc', 'base'], ['optimism']])
  })

  test('retries invalid first pages, honors Ankr cursors and cools down on throttling', async context => {
    const env = { ...workerEnv(), BLOCKSCOUT_API_KEY: 'proapi_fallback' }
    const responses = [
      Response.json({ status: '0', message: 'NOTOK', result: [] }),
      Response.json({
        status: '1',
        message: 'OK',
        result: [{ ...EXPLORER_TRANSACTION, from: CONTRACT }]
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

  test('does not start a fallback when the caller cancels a single chain or batch', async context => {
    const upstream = context.mock.method(globalThis, 'fetch', async () => {
      controller.abort()
      throw new Error('cancelled')
    })
    let controller
    for (const chainIds of [['eip155:1'], ['eip155:1', 'eip155:10']]) {
      controller = new AbortController()
      const request = new Request(V1_HISTORY_URL, {
        ...v1Init({ chainIds }),
        signal: controller.signal
      })
      const response = await evmHistoryWorker.fetch(request, {
        ...workerEnv(),
        BLOCKSCOUT_API_KEY: 'proapi_cancel'
      })
      assert.equal(response.status, 499)
    }
    assert.equal(upstream.mock.callCount(), 2)
  })
})
