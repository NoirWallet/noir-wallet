import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  lookupTransaction,
  getTransactionConfirmations
} from '../../../../src/lib/zcash-node-rpc.ts'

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

test('uses the selected lightwalletd for confirmations when no JSON indexer is configured', async () => {
  const rpc = { nodeRpcUrl: '', rpcUrl: 'https://lightwalletd.example' }
  const txid = '01' + '00'.repeat(30) + 'ff'
  const reply = (data, status = 0) => {
    const trailers = Buffer.from(`grpc-status: ${status}\r\n`)
    return new Response(
      Buffer.concat([
        data ? Buffer.from([0, 0, 0, 0, data.length, ...data]) : Buffer.alloc(0),
        Buffer.from([128, 0, 0, 0, trailers.length]),
        trailers
      ]),
      { headers: { 'content-type': 'application/grpc-web+proto' } }
    )
  }
  let transaction = () => reply([10, 1, 42, 16, 100])
  globalThis.fetch = async (url, init) => {
    const service = `${rpc.rpcUrl}/cash.z.wallet.sdk.rpc.CompactTxStreamer/`
    if (url === service + 'GetLatestBlock') return reply([8, 102])
    assert.equal(url, service + 'GetTransaction')
    assert.deepEqual(Buffer.from(init.body).subarray(7), Buffer.from(txid, 'hex').reverse())
    return transaction()
  }
  assert.deepEqual(await lookupTransaction(rpc, txid), {
    status: 'confirmed',
    confirmations: 3,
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
