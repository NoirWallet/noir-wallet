import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { MempoolObserver, observeMempool } from '../../../../src/infrastructure/worker/mempool-observer.ts'
import { WalletOperationQueue } from '../../../../src/core/worker/wallet-operation-queue.ts'

const headers = { 'content-type': 'application/grpc-web+proto' }
const urls = ['https://primary.example/', 'https://secondary.example']
const path = '/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetMempoolStream'

function frame(bytes, flags = 0) {
  const header = Buffer.alloc(5)
  header[0] = flags
  header.writeUInt32BE(bytes.length, 1)
  return Buffer.concat([header, Buffer.from(bytes)])
}

const trailer = status => frame(`grpc-status: ${status}\r\n`, 0x80)
const transaction = id => frame([10, 1, id])
const response = (...frames) => new Response(Buffer.concat(frames), { headers })

function mockRequests(context, respond) {
  const requests = []
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/GetLightdInfo'))
      return response(frame([34, 4, ...Buffer.from('main')]), trailer(0))
    requests.push({ url, ...init })
    return respond(requests.length)
  })
  return requests
}

test('one stream survives a session touch and discards in-flight hits on replacement or lock', async context => {
  const tick = clock(context)
  const requests = mockRequests(context, () => response(transaction(1), trailer(0)))
  const hits = []
  const pending = Promise.withResolvers()
  const replacement = Promise.withResolvers()
  const hit = { txid: 'ab'.repeat(32), amountZatoshis: '123', accountId: 9 }
  let wallet = {
    network: 'mainnet',
    lightwalletdUrl: urls[0],
    lightwalletdFallbackUrls: [],
    instance: {
      scan_mempool_transactions: async () => pending.promise,
      get_account_hd_index: async () => 4
    }
  }
  const session = new MempoolObserver(
    new WalletOperationQueue(),
    () => wallet,
    (_, rows) => hits.push(...rows)
  )
  const target = {
    walletId: 'wallet',
    network: 'mainnet',
    poolKey: JSON.stringify([urls[0]])
  }
  context.after(() => session.stop())
  session.configure({ id: 'first', ...target, expiresAt: 2000 })
  await tick(50)
  session.configure({ id: 'first', ...target, expiresAt: 3000 })
  session.walletChanged('other')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, false)
  wallet = {
    ...wallet,
    instance: { ...wallet.instance, scan_mempool_transactions: async () => replacement.promise }
  }
  session.walletChanged(target.walletId)
  assert.equal(requests[0].signal.aborted, true)
  pending.resolve([hit])
  await tick(50)
  assert.equal(requests[1].signal.aborted, false)
  session.stop()
  assert.equal(requests[1].signal.aborted, true)
  replacement.resolve([hit])
  await tick(50)
  assert.deepEqual(hits, [])
  session.configure({ id: 'second', ...target, expiresAt: 3000 })
  await tick(50)
  assert.deepEqual(hits, [{ txid: 'ab'.repeat(32), amountZatoshis: '123', accountIndex: 4 }])
  await tick(2000)
  assert.equal(requests[2].signal.aborted, true)
})

function clock(context) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  return async ms => {
    await setImmediate()
    context.mock.timers.tick(ms)
    await setImmediate()
  }
}

function startObserver(context, respond, scan) {
  const tick = clock(context)
  const requests = mockRequests(context, respond)
  const controller = new AbortController()
  const observing = observeMempool({ network: 'mainnet', urls, signal: controller.signal, scan })
  const stop = () => {
    controller.abort()
    return observing
  }
  context.after(stop)
  const hosts = () => requests.map(request => new URL(request.url).hostname)
  return { tick, stop, observing, requests, hosts }
}

const primary = 'primary.example'
const secondary = 'secondary.example'

test('scans complete RawTransaction data before EOF and cancels the open stream', async context => {
  const batches = []
  let cancelled = false
  const body = new ReadableStream({
    start(stream) {
      const split = frame([16, 129, 1, 10, 128, 1, ...Array(128).fill(42)])
      for (const byte of split) stream.enqueue(Uint8Array.of(byte))
      stream.enqueue(
        Buffer.concat([
          transaction(1),
          frame([10, 1, 1, 16, 0]),
          frame([10, 1, 2, 16, ...Array(9).fill(255), 1]),
          frame([10, 1, 3, 10, 1, 4]),
          frame([10, 1, 5, 16, 128]),
          frame([10, 0]),
          frame([10, 2, 6]),
          frame([16, 0]),
          frame([10, 1, 7, 26, 1, 8])
        ])
      )
    },
    cancel() {
      cancelled = true
    }
  })
  const { tick, stop, requests } = startObserver(
    context,
    () => new Response(body, { headers }),
    async batch => batches.push(batch.map(bytes => [...bytes]))
  )
  await tick(50)
  await stop()
  assert.deepEqual(batches, [[Array(128).fill(42), [1], [7]]])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, `https://primary.example${path}`)
  assert.deepEqual(requests[0].body, new Uint8Array(5))
  assert.equal(requests[0].credentials, 'omit')
  assert.equal(requests[0].redirect, 'error')
  assert.ok(requests[0].signal.aborted && cancelled)
})

test('bounds reads during a blocked scan and drops pending work on abort', async context => {
  const started = Promise.withResolvers()
  const scans = []
  let reads = 0
  const body = new ReadableStream(
    {
      pull(stream) {
        stream.enqueue(transaction(++reads))
      }
    },
    { highWaterMark: 0 }
  )
  const { stop } = startObserver(
    context,
    () => new Response(body, { headers }),
    async batch => {
      scans.push(batch.length)
      started.resolve()
      await new Promise(() => {})
    }
  )
  await started.promise
  await setImmediate()
  await stop()
  assert.deepEqual(scans, [8])
  assert.equal(reads, 8)
})

test('retries failed scans and deduplicates successful scans across RPC changes for 60 seconds', async context => {
  const scans = []
  const { tick, hosts } = startObserver(
    context,
    attempt => response(transaction(1), trailer(attempt === 2 ? 14 : 0)),
    async batch => {
      scans.push(batch[0][0])
      if (scans.length === 1) throw new Error('busy')
    }
  )
  await tick(1200)
  await tick(0)
  await tick(2400)
  assert.deepEqual(hosts(), [primary, secondary, primary])
  assert.deepEqual(scans, [1, 1])
  await tick(60_000)
  assert.deepEqual(scans, [1, 1, 1])
})

test('rejects malformed streams, retires unsupported endpoints and never adds a fallback', async context => {
  const scans = []
  const replies = [
    response(frame([10, 1, 1], 1)),
    response(Buffer.from([0, 127, 255, 255, 255]), transaction(2)),
    response(trailer(0), transaction(3)),
    response(trailer(12)),
    new Response(null, { headers: { ...headers, 'grpc-status': '12' } })
  ]
  const { tick, observing, requests, hosts } = startObserver(
    context,
    () => replies.shift(),
    async batch => scans.push(batch)
  )
  await tick(750)
  assert.equal(requests.length, 1)
  await tick(450)
  await tick(2400)
  await tick(4800)
  await observing
  assert.deepEqual(scans, [])
  assert.deepEqual(hosts(), [primary, secondary, primary, secondary, primary])
})

test('rotates stalled and continuously malformed connections and stops retrying on abort', async context => {
  const scans = []
  const { tick, stop, requests, hosts } = startObserver(
    context,
    attempt => {
      if (attempt === 1) return new Promise(() => {})
      if (attempt === 2)
        return response(...Array(32).fill(frame([10, 0])), transaction(2), trailer(0))
      return response(transaction(3), trailer(0))
    },
    async batch => scans.push(batch[0][0])
  )
  await tick(30_000)
  assert.ok(requests[0].signal.aborted)
  await tick(1200)
  await tick(2400)
  await stop()
  await tick(30_000)
  assert.deepEqual(hosts(), [primary, secondary, primary])
  assert.deepEqual(scans, [3])
})

test('keeps an active stream beyond the ordinary request deadline and rotates on idle', async context => {
  const scans = []
  let stream
  const { tick, requests, hosts } = startObserver(
    context,
    () =>
      new Response(
        new ReadableStream({
          start(source) {
            stream = source
          }
        }),
        { headers }
      ),
    async batch => scans.push(batch.length)
  )
  await tick(100_000)
  stream.enqueue(transaction(1))
  await tick(50)
  await tick(100_000)
  assert.deepEqual(scans, [1])
  assert.equal(requests[0].signal.aborted, false)
  await tick(80_000)
  assert.equal(requests[0].signal.aborted, true)
  await tick(1200)
  assert.deepEqual(hosts(), [primary, secondary])
})
