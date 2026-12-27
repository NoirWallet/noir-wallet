import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { lightwalletd } from '../../../../src/infrastructure/chains/zcash/lightwalletd-client.ts'

import {
  lookupTransaction,
  getTransactionConfirmations
} from '../../../../src/infrastructure/chains/zcash/zcash-node-rpc.ts'

const NODE = { nodeRpcUrl: 'https://node.example', rpcUrl: '' }
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function respondOkJson(body) {
  globalThis.fetch = async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
}

const rpc = { id: 'testnet', nodeRpcUrl: '', rpcUrl: 'https://lightwalletd.example' }
const service = `${rpc.rpcUrl}/cash.z.wallet.sdk.rpc.CompactTxStreamer/`

function reply(data, status = 0) {
  const trailers = Buffer.from(`grpc-status: ${status}\r\n`)
  const message = data ? [0, 0, 0, 0, data.length, ...data] : []
  return new Response(Uint8Array.from([...message, 128, 0, 0, 0, trailers.length, ...trailers]), {
    headers: { 'content-type': 'application/grpc-web+proto' }
  })
}

test('reads the chain height only from a functional gRPC-Web endpoint', async () => {
  const client = lightwalletd(rpc, { fetcher: async () => reply([8, 1]) })
  assert.equal(await client.getLatestBlockHeight(), 1)
  const proxy = lightwalletd(rpc, {
    fetcher: async () => new Response('<html/>', { headers: { 'content-type': 'text/html' } })
  })
  await assert.rejects(proxy.getLatestBlockHeight(), /RPC GetLatestBlock returned text\/html/)
})

test('routine probes share measured heights without masking a fresh read or a changed endpoint', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: 100_000 })
  let requests = 0
  globalThis.fetch = async () => reply([8, 100 + ++requests])
  const probe = () => lightwalletd(rpc).getLatestBlockHeight(25_000)
  assert.deepEqual(await Promise.all([probe(), probe()]), [101, 101])
  context.mock.timers.tick(24_999)
  assert.equal(await probe(), 101)
  context.mock.timers.tick(1)
  assert.equal(await probe(), 102)
  assert.equal(await lightwalletd(rpc).getLatestBlockHeight(), 103)
  const other = lightwalletd({ ...rpc, rpcUrl: 'https://other.example' })
  assert.equal(await other.getLatestBlockHeight(25_000), 104)
  assert.equal(requests, 4)
})

test('reads a bounded standard marginal fee from the selected gRPC-Web endpoint', async context => {
  const fetcher = context.mock.fn(async () => reply([8, 0xd8, 0x36]))
  assert.equal(await lightwalletd(rpc, { fetcher }).getStandardMarginalFee(), 7_000)
  assert.deepEqual(
    fetcher.mock.calls.map(call => call.arguments[0]),
    [service + 'GetStandardFee']
  )
})

test('uses the selected lightwalletd for confirmations when no JSON indexer is configured', async context => {
  const txid = '01' + '00'.repeat(30) + 'ff'
  let transaction = () => reply([10, 1, 42, 16, 100])
  globalThis.fetch = async (url, init) => {
    if (url === service + 'GetLatestBlock') return reply([8, 102])
    assert.equal(url, service + 'GetTransaction')
    assert.deepEqual(Buffer.from(init.body).subarray(7), Buffer.from(txid, 'hex').reverse())
    return transaction()
  }
  assert.deepEqual(await lookupTransaction(rpc, txid), {
    status: 'confirmed',
    confirmations: 3,
    blockHeight: 100,
    tip: 102
  })
  transaction = () => reply([10, 1, 42])
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'mempool' })
  transaction = () => reply(null, 5)
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'notfound' })
  const headerOnly = status =>
    new Response(null, {
      headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': status }
    })
  transaction = () => headerOnly('5')
  assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'notfound' })
  for (const invalid of [
    () => headerOnly('14'),
    () => reply(null, 14),
    () => reply([16, 100]),
    () => reply([10, 1, 42, 16, 103])
  ]) {
    transaction = invalid
    assert.deepEqual(await lookupTransaction(rpc, txid), { status: 'error' })
  }

  context.mock.timers.enable({ apis: ['setTimeout'] })
  const pool = {
    ...rpc,
    lightwalletdFallbackUrls: ['https://wrong.example', 'https://backup.example']
  }
  const queried = []
  let backup = () => reply([10, 1, 42, 16, 101])
  globalThis.fetch = async url => {
    const { hostname, pathname } = new URL(url)
    if (pathname.endsWith('/GetLightdInfo')) {
      return reply([34, 4, ...Buffer.from(hostname === 'backup.example' ? 'test' : 'main')])
    }
    queried.push(hostname)
    if (pathname.endsWith('/GetTransaction')) {
      return hostname === 'lightwalletd.example' ? reply([10, 1, 42, 16, 100]) : backup()
    }
    return hostname === 'lightwalletd.example'
      ? new Response(new ReadableStream())
      : reply([8, 102])
  }
  const lookup = async () => {
    const pending = lookupTransaction(pool, txid)
    await new Promise(resolve => setImmediate(resolve))
    context.mock.timers.tick(5000)
    return pending
  }
  assert.deepEqual(await lookup(), {
    status: 'confirmed',
    confirmations: 2,
    blockHeight: 101,
    tip: 102
  })
  assert.deepEqual(queried, [
    'lightwalletd.example',
    'lightwalletd.example',
    'backup.example',
    'backup.example'
  ])
  backup = () => reply(null, 5)
  assert.deepEqual(await lookup(), { status: 'error' })
})

test('classifies a mined tx as confirmed with its confirmation count', async () => {
  respondOkJson({ jsonrpc: '2.0', id: 1, result: { txid: 'abc', confirmations: 12 } })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'confirmed', confirmations: 12 })
  assert.equal(await getTransactionConfirmations(NODE, 'abc'), 12)
})

test('classifies a tx with zero confirmations as mempool', async () => {
  respondOkJson({ result: { txid: 'abc', confirmations: 0 } })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'mempool' })
  assert.equal(await getTransactionConfirmations(NODE, 'abc'), 0)
})

test('treats a missing confirmations field as mempool', async () => {
  respondOkJson({ result: { txid: 'abc' } })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'mempool' })
})

test('maps the -5 RPC error to an authoritative notfound', async () => {
  respondOkJson({ error: { code: -5, message: 'No information available about transaction' } })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'notfound' })
  assert.equal(await getTransactionConfirmations(NODE, 'abc'), null)
})

test('maps any other RPC error code to a transient error', async () => {
  respondOkJson({ error: { code: -8, message: 'boom' } })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'error' })
  assert.equal(await getTransactionConfirmations(NODE, 'abc'), null)
})

test('maps a network failure to a transient error', async () => {
  globalThis.fetch = async () => {
    throw new Error('network down')
  }

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'error' })
  assert.equal(await getTransactionConfirmations(NODE, 'abc'), null)
})

test('maps a non-2xx HTTP response to a transient error', async () => {
  globalThis.fetch = async () => new Response('oops', { status: 500, statusText: 'Server Error' })

  assert.deepEqual(await lookupTransaction(NODE, 'abc'), { status: 'error' })
})
