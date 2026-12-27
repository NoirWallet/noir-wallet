import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.__TRANSPORT_PROVIDERS__ = [
  { id: 'first', name: 'First', page: 'first.html' },
  { id: 'second', name: 'Second', page: 'second.html' }
]

const { getBlockCount, lookupTransaction } = await import('../../../../src/infrastructure/chains/zcash/zcash-node-rpc.ts')
const { request: httpRequest, withFetchBatchTimeout } =
  await import('../../../../src/lib/fetch/index.ts')
const { inspectZcashTransparentAccountHistory } =
  await import('../../../../src/services/chains/zcash/zcash-account-history.ts')
const { readExternalReceiveConfirmations } =
  await import('../../../../src/services/chains/zcash/transparent-history.ts')
const { decodeTransportRelayBody, encodeTransportRelayBody, setTransportPrivateFetchRelay } =
  await import('../../../../src/infrastructure/transport/private-fetch-relay.ts')
const { TRANSPORT_UNAVAILABLE_ERROR } = await import('../../../../src/core/transport/protocol.ts')
const { RheaSwapApi } = await import('../../../../src/services/clients/crosschain-dex/api.ts')
const { getRheaSwapErrorMessage } =
  await import('../../../../src/services/swap/rhea/rhea-swap-client.ts')
const { createEvmRpcClient } =
  await import('../../../../src/infrastructure/chains/evm/evm-rpc-client.ts')

const nodeRpcUrl = 'https://node.example'
const txid = 'fe' + 'ab'.repeat(31)
const reply = result => ({
  status: 200,
  statusText: 'OK',
  headers: [],
  bodyText: JSON.stringify({ result })
})

function route(t, groups, relay) {
  const original = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return {
            [key]: JSON.stringify({
              state: { privateTransportEnabled: true, privateTransportGroups: groups },
              version: 0
            })
          }
        }
      }
    }
  }
  t.after(() => {
    globalThis.chrome = original
  })
  setTransportPrivateFetchRelay(relay)
  return t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ result: { txid, confirmations: 2 } })
  )
}

test('a protected member routes the complete batch once, including with a custom transport', async t => {
  const batch = JSON.stringify([
    { method: 'eth_sendRawTransaction' },
    { method: 'getSignaturesForAddress' }
  ])
  const relayed = t.mock.fn(async request => {
    assert.equal(request.bodyText, batch)
    return reply('protected')
  })
  const direct = route(t, ['history'], relayed)
  const read = t.mock.method(chrome.storage.local, 'get')
  const fetcher = t.mock.fn(async () => Response.json({ result: 'direct' }))
  const request = new Request(nodeRpcUrl, { method: 'POST', body: batch })
  const result = await withFetchBatchTimeout(8000, signal =>
    httpRequest(request, { fetcher, signal })
  )
  assert.equal(result.result, 'protected')
  assert.equal(read.mock.callCount(), 1)
  assert.equal(relayed.mock.callCount(), 1)
  assert.equal(direct.mock.callCount(), 0)
  assert.equal(fetcher.mock.callCount(), 0)
  read.mock.mockImplementation(async () => ({}))
  assert.equal(
    (await httpRequest(nodeRpcUrl, { method: 'POST', body: batch, fetcher })).result,
    'direct'
  )
  assert.equal(fetcher.mock.callCount(), 1)
})

test('protected requests follow the saved provider without substituting a removed channel', async t => {
  const relayed = t.mock.fn(async request => reply(request.providerId))
  const direct = route(t, ['broadcast'], relayed)
  const submit = () =>
    httpRequest(nodeRpcUrl, {
      method: 'POST',
      json: { method: 'eth_sendRawTransaction' }
    })
  const read = chrome.storage.local.get
  let selected = 'second'
  chrome.storage.local.get = async key => {
    const settings = JSON.parse((await read(key))[key])
    settings.state.privateTransportProvider = selected
    return { [key]: settings }
  }
  assert.equal((await submit()).result, 'second')
  selected = 'missing'
  await assert.rejects(submit(), { delivery: 'unsent', retryable: false })
  assert.equal(relayed.mock.callCount(), 1)
  assert.equal(direct.mock.callCount(), 0)
})

test('a late settings read cannot dispatch a submission after its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const read = Promise.withResolvers()
  const relay = t.mock.fn()
  const direct = route(t, ['broadcast'], relay)
  chrome.storage.local.get = () => read.promise
  const pending = httpRequest(nodeRpcUrl, {
    method: 'POST',
    json: { method: 'eth_sendRawTransaction' },
    timeoutMs: 10
  })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(10)
  read.resolve({})
  await assert.rejects(pending, { name: 'FetchTimeoutError' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(direct.mock.callCount(), 0)
  assert.equal(relay.mock.callCount(), 0)
})

test('protected submissions distinguish blocked and unknown delivery without a direct retry', async t => {
  const relayed = t.mock.fn(async () => {
    throw new Error('relay disconnected')
  })
  const direct = route(t, ['broadcast'], relayed)
  const submit = url =>
    httpRequest(url, {
      method: 'POST',
      json: { method: 'eth_sendRawTransaction' }
    })
  await assert.rejects(submit('https://localhost'), { delivery: 'unsent', retryable: false })
  await assert.rejects(submit(nodeRpcUrl), { delivery: 'unknown', retryable: false })
  t.mock.method(chrome.storage.local, 'get', async key => ({ [key]: 'malformed' }))
  await assert.rejects(submit(nodeRpcUrl), { delivery: 'unsent', retryable: false })
  assert.equal(relayed.mock.callCount(), 1)
  assert.equal(direct.mock.callCount(), 0)
})

test('routed reads retain their retry budget and submissions send once on HTTP errors', async t => {
  const relay = t.mock.fn(async () => ({ ...reply(null), status: 503 }))
  const direct = route(t, ['estimate', 'broadcast'], relay)
  const api = new RheaSwapApi({ baseUrl: nodeRpcUrl, retry: { baseDelayMs: 0 } })
  await assert.rejects(api.quote({}), { code: 'HTTP_ERROR', stage: 'quote', retryable: true })
  assert.equal(relay.mock.callCount(), 3)
  await assert.rejects(api.orderStatus({}), { code: 'HTTP_ERROR', stage: 'status' })
  assert.equal(relay.mock.callCount(), 6)
  await assert.rejects(api.submitOrder({}), { code: 'HTTP_ERROR', stage: 'submit' })
  assert.equal(relay.mock.callCount(), 7)
  assert.equal(direct.mock.callCount(), 0)
})

test('a routed quote uses the relay deadline and cancellation stops its retry delay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const relay = t.mock.fn(async () => {
    t.mock.timers.tick(30)
    return { ...reply(null), status: 429 }
  })
  const direct = route(t, ['estimate'], relay)
  const api = new RheaSwapApi({ baseUrl: nodeRpcUrl, timeoutMs: 20, retry: { baseDelayMs: 1000 } })
  const cancelled = assert.rejects(api.quote({}, controller.signal), {
    code: 'REQUEST_ABORTED',
    retryable: false
  })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await cancelled
  t.mock.timers.tick(2000)
  assert.equal(relay.mock.callCount(), 1)
  assert.equal(direct.mock.callCount(), 0)
})

test('only an unanswered order submission needs recovery, without retrying or going direct', async t => {
  const api = new RheaSwapApi({ baseUrl: nodeRpcUrl })
  let reason = TRANSPORT_UNAVAILABLE_ERROR
  const relay = t.mock.fn(async () => {
    throw new Error(reason)
  })
  const direct = route(t, ['broadcast'], relay)
  const check = (operation, delivery, recovery) =>
    assert.rejects(operation, error => {
      assert.equal(error.retryable, false)
      assert.equal(error.cause.delivery, delivery)
      assert.equal(getRheaSwapErrorMessage(error).includes('Check Activity'), recovery)
      return true
    })
  await check(api.submitOrder({}), 'unsent', false)
  reason = 'relay disconnected'
  await check(api.build({}), 'unknown', false)
  await check(api.submitOrder({}), 'unknown', true)
  assert.equal(relay.mock.callCount(), 3)
  assert.equal(direct.mock.callCount(), 0)
})

test('metadata on a shared EVM client does not exempt a later recipient check', async t => {
  const rpc = createEvmRpcClient({ chainId: 'eip155:1', rpcUrl: nodeRpcUrl })
  const address = `0x${'11'.repeat(20)}`
  const direct = route(t, ['estimate'], async request => ({
    ...reply(null),
    bodyText: JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(request.bodyText).id, result: '0x' })
  }))
  direct.mock.mockImplementation(async (_, init) =>
    Response.json({
      jsonrpc: '2.0',
      id: JSON.parse(init.body).id,
      result: '0x01'
    })
  )
  assert.equal(await rpc.getCode(address, undefined, 'metadata'), '0x01')
  assert.equal(await rpc.getCode(address), '0x')
  assert.equal(direct.mock.callCount(), 1)
})

test('transparent account discovery routes both JSON calls independently of status monitoring', async t => {
  const methods = []
  const direct = route(t, ['history'], async request => {
    const { method } = JSON.parse(request.bodyText)
    methods.push(method)
    return reply(method === 'getaddresstxids' ? [txid] : { txid, height: 500_000 })
  })
  const history = await inspectZcashTransparentAccountHistory({
    nodeRpcUrl,
    transparentAddress: 't1test',
    network: 'mainnet'
  })
  assert.equal(history.status, 'used')
  assert.deepEqual(methods, ['getaddresstxids', 'getrawtransaction'])
  assert.equal(direct.mock.callCount(), 0)
  assert.deepEqual(await lookupTransaction({ nodeRpcUrl }, txid), {
    status: 'confirmed',
    confirmations: 2
  })
  assert.equal(direct.mock.callCount(), 1)
})

test('lightwalletd receipt history routes binary GetTransaction separately from status and the public tip', async t => {
  const rpc = { id: 'mainnet', rpcUrl: 'https://lightwalletd.example' }
  const requests = []
  const direct = route(t, ['history'], async request => {
    requests.push(request)
    const trailer = Buffer.from('grpc-status: 0\r\n')
    return {
      status: 200,
      statusText: 'OK',
      headers: [['content-type', 'application/grpc-web+proto']],
      ...encodeTransportRelayBody(
        Uint8Array.of(0, 0, 0, 0, 5, 10, 1, 42, 16, 100, 128, 0, 0, 0, trailer.length, ...trailer)
      )
    }
  })
  const directMethods = []
  direct.mock.mockImplementation(async url => {
    const method = new URL(url).pathname.split('/').pop()
    directMethods.push(method)
    const headers = { 'content-type': 'application/grpc-web+proto' }
    if (method === 'GetTransaction')
      return new Response(null, { headers: { ...headers, 'grpc-status': '5' } })
    const trailer = Buffer.from('grpc-status: 0\r\n')
    return new Response(
      Uint8Array.of(0, 0, 0, 0, 2, 8, 102, 128, 0, 0, 0, trailer.length, ...trailer),
      { headers }
    )
  })
  const receipt = { id: `wasm_${txid}`, txHash: txid, type: 'receive', status: 'confirming' }
  const { observed } = await readExternalReceiveConfirmations([receipt], rpc, 102)
  assert.deepEqual(observed.get(txid), { confirmations: 3, blockHeight: 100 })
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'notfound' })
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /\/GetTransaction$/)
  assert.deepEqual(
    Buffer.from(decodeTransportRelayBody(requests[0])).subarray(7),
    Buffer.from(txid, 'hex').reverse()
  )
  assert.deepEqual(directMethods, ['GetLatestBlock', 'GetTransaction'])
  setTransportPrivateFetchRelay(async () => {
    throw new Error('tunnel unavailable')
  })
  const pool = { ...rpc, lightwalletdFallbackUrls: ['https://backup.example'] }
  assert.deepEqual(await lookupTransaction(pool, txid, undefined, 'history'), { status: 'error' })
  assert.deepEqual(directMethods, ['GetLatestBlock', 'GetTransaction'])
})

test('private monitoring trusts node not-found only on HTTP success and never retries directly', async t => {
  const rpc = { nodeRpcUrl }
  const notFound = {
    ...reply(null),
    bodyText: JSON.stringify({ error: { code: -5, message: 'not found' } })
  }
  const direct = route(t, ['broadcast'], async () => notFound)
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'notfound' })
  setTransportPrivateFetchRelay(async () => ({ ...notFound, status: 502 }))
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'error' })
  setTransportPrivateFetchRelay(async () => {
    throw new Error('tunnel unavailable')
  })
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'error' })
  assert.equal(await getBlockCount(rpc), null)
  assert.equal(direct.mock.callCount(), 0)
})
