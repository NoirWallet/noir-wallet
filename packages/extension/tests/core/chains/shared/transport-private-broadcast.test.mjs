import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.__TRANSPORT_PROVIDERS__ = [
  { id: 'first', name: 'First', page: 'first.html' },
  { id: 'second', name: 'Second', page: 'second.html' }
]
globalThis.DedicatedWorkerGlobalScope = class {}

const { RPC_PROBE_TIMEOUT_MS } = await import('../../../../src/config/rpc-endpoints.ts')
const {
  TRANSPORT_PRIVATE_BROADCAST_PORT_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  TRANSPORT_INCOMPLETE_ERROR
} = await import('../../../../src/core/transport/protocol.ts')
const { createTransportPrivateBroadcastFetch } =
  await import('../../../../src/infrastructure/transport/worker-private-broadcast-fetch.ts')
const { serveTransportWorkerPort } =
  await import('../../../../src/infrastructure/transport/worker-port-host.ts')
const { ZcashWorkerClient, onZcashWorkerCreated } =
  await import('../../../../src/infrastructure/worker/client.ts')
const { installWasmWorkerWindowCompatibility } =
  await import('../../../../src/infrastructure/worker/wasm-worker-runtime.ts')
const { lightwalletd } =
  await import('../../../../src/infrastructure/chains/zcash/lightwalletd-client.ts')
const { getRetryableWalletRpcUserMessage } =
  await import('../../../../src/core/zcash/wallet-rpc-errors.ts')
const { TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE, TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE } =
  await import('../../../../src/lib/fetch/errors.ts')
const { classifyError } = await import('../../../../src/lib/errors.ts')

const origin = 'https://indexer.example'
const service = `${origin}/cash.z.wallet.sdk.rpc.CompactTxStreamer/`
const enabled = {
  providerId: 'first',
  enabled: true,
  groups: { estimate: true, broadcast: true, history: true }
}
const send = () =>
  new Request(service + 'SendTransaction', { method: 'POST', body: Uint8Array.of(0, 255, 1) })
const response = (body = Uint8Array.of(7)) => ({
  status: 200,
  statusText: 'OK',
  headers: [['content-type', 'application/grpc-web+proto']],
  body
})

function worker(t, { onDirect, ...overrides } = {}) {
  let receive
  const direct = []
  const runtime = {
    addEventListener: (_, listener) => {
      receive = listener
    },
    setTimeout,
    clearTimeout,
    performance,
    async fetch(input, init) {
      direct.push(new Request(input, init))
      onDirect?.()
      init.signal.throwIfAborted()
      return new Response(Uint8Array.of(1))
    }
  }
  const adapter = createTransportPrivateBroadcastFetch(runtime, {
    base: 'chrome-extension://test/worker.js',
    modeTimeoutMs: 500,
    ...overrides
  })
  installWasmWorkerWindowCompatibility(runtime, adapter.resolve)
  function connect(fetch, readRouting = async () => enabled) {
    const { port1, port2 } = new MessageChannel()
    const dispose = serveTransportWorkerPort(port1, { readRouting, fetch })
    t.after(() => {
      dispose()
      port2.close()
    })
    let stopped = false
    receive({
      data: { type: TRANSPORT_PRIVATE_BROADCAST_PORT_MESSAGE },
      ports: [port2],
      stopImmediatePropagation() {
        stopped = true
      }
    })
    assert.equal(stopped, true)
    return dispose
  }
  return { runtime, adapter, direct, connect }
}

test('both WASM fetch APIs keep the 90s direct deadline off private broadcasts', async t => {
  const { runtime, connect, direct } = worker(t)
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', ms =>
    ms === 90_000 ? AbortSignal.abort(new Error('direct deadline')) : timeout(ms)
  )
  const requests = []
  connect(async request => {
    requests.push(request)
    return response()
  })
  for (const scope of [runtime, runtime.window]) {
    const reply = await scope.fetch(send(), { signal: AbortSignal.timeout(150_000) })
    assert.deepEqual([...new Uint8Array(await reply.arrayBuffer())], [7])
    await assert.rejects(scope.fetch(service + 'GetLatestBlock'), /direct deadline/)
  }
  assert.deepEqual(
    requests.map(request => [...request.body]),
    [
      [0, 255, 1],
      [0, 255, 1]
    ]
  )
  assert.deepEqual(
    direct.map(request => request.url),
    [service + 'GetLatestBlock', service + 'GetLatestBlock']
  )
})

test('a Worker fee quote makes one routing decision and honors the current switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = () => t.mock.timers.tick(RPC_PROBE_TIMEOUT_MS)
  const { runtime, connect, direct } = worker(t, { onDirect: advance })
  const original = globalThis.fetch
  globalThis.fetch = runtime.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  let decisions = 0
  const fees = []
  connect(
    async (request, _signal, providerId) => {
      assert.equal(providerId, 'second')
      fees.push(request.url)
      advance()
      const trailer = Buffer.from('grpc-status: 0\r\n')
      return response(
        Uint8Array.of(0, 0, 0, 0, 3, 8, 136, 39, 128, 0, 0, 0, trailer.length, ...trailer)
      )
    },
    async () => {
      decisions += 1
      return decisions === 1
        ? { ...enabled, providerId: 'second' }
        : { ...enabled, groups: { ...enabled.groups, estimate: false } }
    }
  )
  const quote = lightwalletd({ id: 'mainnet', rpcUrl: origin }).getStandardMarginalFee
  assert.equal(await quote(), 5000)
  assert.equal(decisions, 1)
  await assert.rejects(quote(), { name: 'FetchTimeoutError' })
  assert.equal(decisions, 2)
  assert.deepEqual(fees, [service + 'GetStandardFee'])
  assert.deepEqual(
    direct.map(request => request.url),
    fees
  )
})

test('sync reads go direct only during sync without queued or running sends', async t => {
  const { adapter, runtime, direct } = worker(t)
  const read = () => runtime.fetch(service + 'GetTransaction')
  const blocked = { message: TRANSPORT_UNAVAILABLE_ERROR }
  await assert.rejects(
    adapter.duringWalletSync(async () => {
      await read()
      await assert.rejects(runtime.fetch(service + 'GetTaddressTransactions'), blocked)
      await assert.rejects(runtime.fetch(send()), blocked)
      await assert.rejects(runtime.fetch(service + 'GetStandardFee'), blocked)
      const first = adapter.beginSend()
      const second = adapter.beginSend()
      first()
      first()
      await assert.rejects(read(), blocked)
      await assert.rejects(runtime.window.fetch(service + 'GetTaddressTxids'), blocked)
      second()
      await read()
      throw new Error('sync interrupted')
    }),
    /sync interrupted/
  )
  await assert.rejects(read(), blocked)
  assert.equal(direct.length, 2)
})

test('only a complete off decision releases the original broadcast to direct fetch', async t => {
  const { runtime, direct, connect } = worker(t)
  let routing = { ...enabled, enabled: false, groups: {} }
  connect(
    async () => assert.fail('unexpected tunnel request'),
    async () => routing
  )
  await assert.rejects(runtime.fetch(send()), { message: TRANSPORT_UNAVAILABLE_ERROR })
  routing = { ...enabled, providerId: 'missing' }
  await assert.rejects(runtime.fetch(send()), { message: TRANSPORT_UNAVAILABLE_ERROR })
  routing = { ...enabled, enabled: false }
  await runtime.fetch(send())
  assert.equal(direct.length, 1)
  assert.deepEqual([...new Uint8Array(await direct[0].arrayBuffer())], [0, 255, 1])
})

test(
  'caller abort, timeout and port replacement withdraw pending requests at the host',
  { timeout: 3000 },
  async t => {
    for (const reason of ['abort', 'timeout', 'replace']) {
      const { runtime, direct, connect } = worker(
        t,
        reason === 'timeout' ? { requestTimeoutMs: 50 } : {}
      )
      const started = Promise.withResolvers()
      const withdrawn = Promise.withResolvers()
      connect(async (_, signal) => {
        started.resolve()
        signal.addEventListener('abort', () => withdrawn.resolve(), { once: true })
        await withdrawn.promise
        throw new Error('withdrawn')
      })
      const caller = new AbortController()
      const pending = runtime.fetch(send(), { signal: caller.signal })
      await started.promise
      if (reason === 'abort') caller.abort(new Error('cancelled by caller'))
      if (reason === 'replace') connect(async () => assert.fail('unexpected retry'))
      await assert.rejects(pending, {
        message: reason === 'abort' ? 'cancelled by caller' : TRANSPORT_INCOMPLETE_ERROR
      })
      await withdrawn.promise
      assert.deepEqual(direct, [])
    }
  }
)

test('recreating a Worker withdraws its queued broadcast without a cancel message', async t => {
  const originalWorker = globalThis.Worker
  globalThis.Worker = class {
    terminate() {}
  }
  const client = Object.create(ZcashWorkerClient.prototype)
  client.environment = 'offscreen'
  client.initDedup = { reset() {} }
  t.after(() => {
    onZcashWorkerCreated(null)
    client.recoverWorkerAfterRpcTimeout('wallet.syncNextBatch')
    globalThis.Worker = originalWorker
  })

  const queued = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const submitted = []
  let runtime
  onZcashWorkerCreated(() => {
    const current = worker(t)
    runtime = current.runtime
    return current.connect(async (request, signal) => {
      queued.resolve(signal)
      await ready.promise
      signal.throwIfAborted()
      submitted.push(request.url)
      return response()
    })
  })

  client.recreateWorker()
  const caller = new AbortController()
  const pending = runtime.fetch(send(), { signal: caller.signal })
  const signal = await queued.promise
  client.recreateWorker()
  assert.equal(signal.aborted, true)
  caller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  ready.resolve()
  assert.equal((await runtime.fetch(send())).status, 200)
  assert.deepEqual(submitted, [service + 'SendTransaction'])
})

test('tunnel failures preserve unsent versus unknown through WASM wrapping, without retry', async t => {
  const { runtime, connect, direct } = worker(t)
  let error = TRANSPORT_UNAVAILABLE_ERROR
  connect(async () => {
    throw new Error(error)
  })
  const checkFailure = async (expectedMessage, retryable) => {
    await assert.rejects(runtime.fetch(send()), failure => {
      const message = `All zero-indexer endpoints failed: error sending request: ${failure}`
      assert.equal(getRetryableWalletRpcUserMessage(message), expectedMessage)
      const classified = classifyError(new Error(message))
      assert.equal(classified.userMessage, expectedMessage)
      assert.equal(classified.retryable, retryable)
      return true
    })
  }
  await checkFailure(TRANSPORT_BROADCAST_UNAVAILABLE_MESSAGE, true)
  error = 'tunnel connection interrupted'
  await checkFailure(TRANSPORT_BROADCAST_INCOMPLETE_MESSAGE, false)
  assert.deepEqual(direct, [])
})

test('the Worker learns the saved routing choice, or that it cannot be learned', async t => {
  const unconnected = worker(t)
  assert.equal(await unconnected.adapter.routing(), null)

  const connected = worker(t)
  connected.connect(async () => response())
  assert.deepEqual(await connected.adapter.routing(), enabled)
  assert.equal(await connected.adapter.usesPrivateBroadcast(), true)

  const unreadable = worker(t)
  unreadable.connect(
    async () => response(),
    async () => {
      throw new Error('Private broadcast preference is unavailable')
    }
  )
  assert.equal(await unreadable.adapter.routing(), null)
  await assert.rejects(unreadable.adapter.usesPrivateBroadcast(), {
    message: TRANSPORT_UNAVAILABLE_ERROR
  })
})
