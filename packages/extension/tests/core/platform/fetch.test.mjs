import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { installWasmWorkerWindowCompatibility } from '../../../src/infrastructure/worker/wasm-worker-runtime'
import {
  createSharedPublicJsonRequest,
  FetchHttpError,
  FetchResponseTooLargeError,
  FetchTimeoutError,
  request
} from '../../../src/lib/fetch'

const url = 'https://example.test/data'

function hangingResponse(status = 200) {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"ok":'))
    },
    cancel() {
      cancelled = true
    }
  })
  return {
    response: new Response(body, { status }),
    wasCancelled: () => cancelled
  }
}
test('Zcash WASM transports return a live response and abort with the caller', async () => {
  const { response } = hangingResponse()
  const requestSignals = []
  const runtime = {
    fetch: async (_input, init) => {
      requestSignals.push(init.signal)
      return response
    },
    setTimeout,
    clearTimeout,
    performance
  }
  installWasmWorkerWindowCompatibility(runtime)
  const caller = new AbortController()
  const request = new Request('https://example.test/grpc', { signal: caller.signal })
  assert.equal(await runtime.fetch(request), response)
  assert.equal(await runtime.window.fetch(request), response)
  assert.equal(response.body.locked, false)
  assert.equal(requestSignals.length, 2)
  for (const signal of requestSignals) assert.equal(signal.aborted, false)
  caller.abort(new Error('Scan cancelled'))
  for (const signal of requestSignals) assert.equal(signal.reason, caller.signal.reason)
  await response.body.cancel()
})

describe('Zcash WASM transparent history transport', () => {
  const historyUrl = 'https://example.test/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetTaddressTxids'
  const data = Uint8Array.of(0, 0, 0, 0, 1, 42)
  const trailer = status => {
    const contents = new TextEncoder().encode(`grpc-status: ${status}\r\n`)
    return Uint8Array.of(128, 0, 0, 0, contents.length, ...contents)
  }

  async function readHistory(chunks, headers = {}) {
    const runtime = {
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk)
              controller.close()
            }
          }),
          { headers: { 'content-type': 'application/grpc-web+proto', ...headers } }
        ),
      setTimeout,
      clearTimeout,
      performance
    }
    installWasmWorkerWindowCompatibility(runtime)
    return new Uint8Array(await (await runtime.window.fetch(new Request(historyUrl))).arrayBuffer())
  }

  test('preserves successful binary frames split across chunks', async () => {
    const ok = trailer(0)
    assert.deepEqual(
      await readHistory([data.subarray(0, 3), data.subarray(3), ok.subarray(0, 7), ok.subarray(7)]),
      Uint8Array.of(...data, ...ok)
    )
  })

  test('rejects nonzero or missing terminal status even after valid data', async () => {
    await assert.rejects(readHistory([data, trailer(13)]), /history stream failed/)
    await assert.rejects(
      readHistory([data, trailer(13)], { 'grpc-status': '0' }),
      /history stream failed/
    )
    await assert.rejects(readHistory([data, trailer(0).subarray(0, -1)]), /Incomplete transparent/)
  })
})

describe('bounded fetch response consumption', () => {
  for (const status of [200, 503]) {
    test(`times out and cancels a stalled HTTP ${status} body`, async () => {
      const stalled = hangingResponse(status)
      await assert.rejects(
        request(url, { fetcher: async () => stalled.response, timeoutMs: 20 }),
        FetchTimeoutError
      )
      assert.equal(stalled.wasCancelled(), true)
    })
  }

  for (const signalSource of ['options', 'Request']) {
    test(`honors external abort from ${signalSource} during body consumption`, async () => {
      const stalled = hangingResponse()
      const controller = new AbortController()
      const reason = new Error('Caller cancelled')
      const [input, signal] =
        signalSource === 'Request'
          ? [new Request(url, { signal: controller.signal }), undefined]
          : [url, controller.signal]
      const pending = request(input, { signal, fetcher: async () => stalled.response })
      await new Promise(resolve => setImmediate(resolve))
      controller.abort(reason)
      await assert.rejects(pending, error => error === reason)
      assert.equal(stalled.wasCancelled(), true)
    })
  }

  for (const declared of [true, false]) {
    test(`rejects an oversized ${declared ? 'Content-Length' : 'stream without Content-Length'}`, async t => {
      const cancel = t.mock.fn()
      const body = new ReadableStream({
        start(controller) {
          if (!declared) controller.enqueue(new Uint8Array(12))
        },
        cancel
      })
      const headers = declared ? { 'content-length': '100' } : {}
      await assert.rejects(
        request(url, { fetcher: async () => new Response(body, { headers }), maxBytes: 10 }),
        FetchResponseTooLargeError
      )
      assert.equal(cancel.mock.callCount(), 1)
    })
  }

  test('includes bounded HTTP error details only when allowed', async () => {
    const fetcher = async () =>
      Response.json(
        { message: 'Try a smaller amount' },
        {
          status: 429,
          statusText: 'Provider details',
          headers: { 'retry-after': '120' }
        }
      )
    await assert.rejects(
      request(url, { fetcher }),
      error =>
        error instanceof FetchHttpError &&
        error.status === 429 &&
        error.detail === 'Try a smaller amount' &&
        error.retryAfter === '120'
    )
    await assert.rejects(request(url, { fetcher, errorDetails: false }), {
      status: 429,
      message: 'HTTP 429: Request failed',
      statusText: '',
      detail: undefined,
      retryAfter: undefined
    })
  })

  test('bounds a large error body and cancels its stream', async t => {
    const cancel = t.mock.fn()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('error'.repeat(4000)))
      },
      cancel
    })
    const fetcher = async () =>
      new Response(body, { status: 400, headers: { 'content-type': 'text/plain' } })
    await assert.rejects(
      request(url, { fetcher }),
      error => error instanceof FetchHttpError && error.detail?.length === 300
    )
    assert.equal(cancel.mock.callCount(), 1)
  })

  test('preserves an authoritative HTTP status when its ignored body stalls', async () => {
    const stalled = hangingResponse(404)
    const response = await request(url, {
      fetcher: async () => stalled.response,
      responseType: 'response',
      timeoutMs: 200,
      acceptHttpErrors: 'status-only'
    })
    assert.equal(response.status, 404)
    assert.equal(stalled.wasCancelled(), true)
  })

  test('a stalled cancellation does not keep the caller pending after the deadline', async () => {
    const body = new ReadableStream({ cancel: () => new Promise(() => {}) })
    await assert.rejects(
      request(url, {
        fetcher: async () => new Response(body),
        responseType: 'response',
        timeoutMs: 20
      }),
      FetchTimeoutError
    )
  })
})

test('parses JSON by default and preserves status, headers and bytes for Response clients', async () => {
  const fetcher = async () => Response.json({ ok: true })
  assert.deepEqual(await request(url, { fetcher }), { ok: true })
  const response = await request(url, { fetcher, responseType: 'response' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/json')
  assert.deepEqual(await response.json(), { ok: true })

  const image = await request(url, {
    fetcher: async () =>
      new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'image/png' } }),
    responseType: 'response'
  })
  const blob = await image.blob()
  assert.equal(blob.type, 'image/png')
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3])
})

test('preserves an empty HTTP 204 response', async () => {
  const response = await request(url, {
    fetcher: async () => new Response(null, { status: 204 }),
    responseType: 'response'
  })
  assert.equal(response.status, 204)
  assert.equal(await response.text(), '')
})

test('a failed public read is shared until its refresh interval expires, then retries', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const stalled = hangingResponse()
  const fetcher = t.mock.method(globalThis, 'fetch', async () => stalled.response)
  const read = createSharedPublicJsonRequest(url, 60_000)
  const pending = read()
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(59_999)
  await assert.rejects(pending, FetchTimeoutError)
  assert.equal(stalled.wasCancelled(), true)
  fetcher.mock.mockImplementation(async () => Response.json({ ok: true }))
  await assert.rejects(read(), FetchTimeoutError)
  t.mock.timers.tick(1)
  assert.deepEqual(await read(), { ok: true })
  assert.equal(fetcher.mock.callCount(), 2)
})
