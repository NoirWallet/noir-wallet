import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TransportTunnelSupervisor } from '../../../../src/infrastructure/transport/tunnel-supervisor.ts'

const NODE = 'https://node.example'
const OTHER = 'https://other.example'
const TIMEOUTS = { setup: 90, check: 60, recheck: 20, fetch: 150 }
const FRESH_MS = 1_000
const REJECTION_MEMORY_MS = 5_000

const ok = () => ({ status: 200, statusText: 'OK', headers: [], body: new Uint8Array([1]) })
const send = origin => ({
  url: `${origin}/svc/SendTransaction`,
  method: 'POST',
  headers: [],
  body: new Uint8Array([9])
})

/**
 * A supervisor over scripted tunnels. `respond(request, link)` decides every tunnel answer;
 * each link records its calls as `METHOD url@timeout`.
 */
function createHarness(respond = () => ok(), idleCloseMs) {
  const harness = { time: 0, links: [], respond, opening: null }
  const openLink = async () => {
    if (harness.opening) await harness.opening
    const pending = new Set()
    const link = {
      index: harness.links.length,
      calls: [],
      alive: true,
      closed: false,
      async setup(timeoutMs) {
        link.calls.push(`setup@${timeoutMs}`)
      },
      fetch(request, timeoutMs) {
        link.calls.push(`${request.method} ${request.url}@${timeoutMs}`)
        return new Promise((resolve, reject) => {
          pending.add(reject)
          Promise.resolve()
            .then(() => harness.respond(request, link))
            .then(resolve, reject)
        })
      },
      isAlive: () => link.alive && !link.closed,
      close() {
        link.closed = true
        for (const reject of pending) reject(new Error('Private broadcast network was reset'))
      }
    }
    harness.links.push(link)
    return link
  }
  harness.supervisor = new TransportTunnelSupervisor({
    openLink,
    now: () => harness.time,
    setupTimeoutMs: TIMEOUTS.setup,
    healthCheckTimeoutMs: TIMEOUTS.check,
    recheckTimeoutMs: TIMEOUTS.recheck,
    healthFreshMs: FRESH_MS,
    rejectionMemoryMs: REJECTION_MEMORY_MS,
    idleCloseMs,
    fetchTimeoutMs: TIMEOUTS.fetch,
    maxBuildAttempts: 3
  })
  return harness
}

const isProbe = request => request.method === 'GET'
const challenged = () => ({
  status: 403,
  statusText: 'Forbidden',
  headers: [
    ['Server', 'cloudflare'],
    ['CF-Mitigated', 'challenge']
  ],
  body: new Uint8Array([1])
})

test('the first request builds a tunnel, proves the destination, then sends', async () => {
  const harness = createHarness()
  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  assert.equal(harness.links.length, 1)
  assert.deepEqual(harness.links[0].calls, [
    `setup@${TIMEOUTS.setup}`,
    `GET ${NODE}/@${TIMEOUTS.check}`,
    `POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])
})

test('idle expiry respects prewarm and pending sends, then rebuilds without replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const harness = createHarness(
    request => {
      if (isProbe(request)) return ok()
      sent.resolve()
      return answer.promise
    },
    () => 100
  )
  await harness.supervisor.prewarm([NODE])
  t.mock.timers.tick(80)
  await harness.supervisor.prewarm([NODE])
  t.mock.timers.tick(80)
  assert.equal(harness.links[0].closed, false)
  const pending = harness.supervisor.fetch(send(NODE))
  await sent.promise
  t.mock.timers.tick(200)
  assert.equal(harness.links[0].closed, false)
  answer.resolve(ok())
  assert.equal((await pending).status, 200)
  t.mock.timers.tick(100)
  assert.equal(harness.links[0].closed, true)
  await harness.supervisor.prewarm([NODE])
  assert.equal(harness.links.length, 2)
  assert.equal(
    harness.links.flatMap(link => link.calls).filter(call => call.startsWith('POST')).length,
    1
  )
})

test('a tunnel that cannot reach the destination is replaced', async () => {
  const harness = createHarness((request, link) => {
    if (link.index === 0) throw new Error('exit unreachable')
    return ok()
  })
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 2)
  assert.equal(harness.links[0].closed, true)
  // The request itself never entered the unusable tunnel.
  assert.deepEqual(harness.links[0].calls, [
    `setup@${TIMEOUTS.setup}`,
    `GET ${NODE}/@${TIMEOUTS.check}`
  ])
  assert.equal(harness.links[1].closed, false)
})

test('an exit the destination challenges is replaced before the request is sent', async () => {
  const harness = createHarness((request, link) => (link.index === 0 ? challenged() : ok()))
  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  assert.equal(harness.links.length, 2)
  assert.equal(harness.links[0].closed, true)
  assert.ok(!harness.links[0].calls.some(call => call.startsWith('POST')))
  assert.ok(harness.links[1].calls.includes(`POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`))
})

test("a destination's own refusal still proves the tunnel reaches it", async () => {
  const forbidden = () => ({ ...ok(), status: 403, statusText: 'Forbidden' })
  const harness = createHarness(request => (isProbe(request) ? forbidden() : ok()))
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 1)
  assert.ok(harness.links[0].calls.some(call => call.startsWith('POST')))
})

test('an exit challenged after it was proven is replaced before the next request', async () => {
  let challenging = false
  const harness = createHarness((request, link) =>
    challenging && link.index === 0 ? challenged() : ok()
  )
  await harness.supervisor.fetch(send(NODE))
  challenging = true

  // The challenged answer goes back to the caller; the request is not repeated.
  const refused = await harness.supervisor.fetch(send(NODE))
  assert.equal(refused.status, 403)
  assert.equal(harness.links.length, 1)

  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  assert.equal(harness.links.length, 2)
  assert.equal(harness.links[0].closed, true)
  assert.deepEqual(harness.links[0].calls.slice(3), [
    `POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`,
    `GET ${NODE}/@${TIMEOUTS.check}`
  ])
})

test('the request is refused once every allowed tunnel failed its destination check', async () => {
  const harness = createHarness(() => {
    throw new Error('exit unreachable')
  })
  await assert.rejects(
    harness.supervisor.fetch(send(NODE)),
    /Private broadcast network unavailable: exit unreachable/
  )
  assert.equal(harness.links.length, 3)
  assert.ok(harness.links.every(link => link.closed))
  assert.ok(harness.links.every(link => !link.calls.some(call => call.startsWith('POST'))))
})

test('a recently proven destination is used without another check', async () => {
  const harness = createHarness()
  await harness.supervisor.fetch(send(NODE))
  harness.time += FRESH_MS
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].calls.filter(call => call.startsWith('GET')).length, 1)
  // A completed request proves the destination again.
  harness.time += FRESH_MS
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links[0].calls.filter(call => call.startsWith('GET')).length, 1)
})

test('an idle tunnel is checked again briefly before it carries a request', async () => {
  const harness = createHarness()
  await harness.supervisor.fetch(send(NODE))
  harness.time += FRESH_MS + 1
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 1)
  assert.deepEqual(harness.links[0].calls.slice(3), [
    `GET ${NODE}/@${TIMEOUTS.recheck}`,
    `POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])
})

test('an idle tunnel that stopped forwarding is rebuilt before the request is sent', async () => {
  let dead = false
  const harness = createHarness((request, link) => {
    if (dead && link.index === 0) throw new Error('Private tunnel fetch timed out')
    return ok()
  })
  await harness.supervisor.fetch(send(NODE))
  dead = true
  harness.time += FRESH_MS + 1

  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  assert.equal(harness.links.length, 2)
  assert.equal(harness.links[0].closed, true)
  // The dead tunnel saw only the brief check, not the request.
  assert.deepEqual(harness.links[0].calls.slice(3), [`GET ${NODE}/@${TIMEOUTS.recheck}`])
  assert.deepEqual(harness.links[1].calls, [
    `setup@${TIMEOUTS.setup}`,
    `GET ${NODE}/@${TIMEOUTS.check}`,
    `POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])
})

test('a dead idle tunnel does not use up an attempt to build its replacement', async () => {
  let dead = false
  const harness = createHarness((request, link) => {
    // The idle tunnel stopped forwarding, and the next two exits fail their check too.
    if (dead && link.index <= 2) throw new Error('Private tunnel fetch timed out')
    return ok()
  })
  await harness.supervisor.fetch(send(NODE))
  dead = true
  harness.time += FRESH_MS + 1

  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  assert.equal(harness.links.length, 4)
  assert.ok(harness.links.slice(0, 3).every(link => link.closed))
  assert.ok(harness.links[3].calls.includes(`POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`))
})

test('a failed request discards the tunnel and the next request rebuilds it', async () => {
  let failRequests = true
  const harness = createHarness(request => {
    if (!isProbe(request) && failRequests) throw new Error('Private tunnel fetch timed out')
    return ok()
  })
  await assert.rejects(harness.supervisor.fetch(send(NODE)), /Private tunnel fetch timed out/)
  assert.equal(harness.links[0].closed, true)
  // The request may have reached the node, so it is not repeated on a new tunnel.
  assert.equal(harness.links.length, 1)

  failRequests = false
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 2)
})

test('a pending prewarm allows a read after setup but holds the broadcast until proven', async () => {
  let release
  const pending = new Promise(resolve => {
    release = resolve
  })
  const harness = createHarness(request => (isProbe(request) ? pending : ok()))
  const warming = harness.supervisor.prewarm([NODE])
  const broadcast = harness.supervisor.fetch(send(NODE))
  const read = { url: `${OTHER}/rpc`, method: 'POST', headers: [], body: null }
  try {
    const result = await harness.supervisor.fetch(read, undefined, false, { limitMs: 500 })
    assert.equal(result.status, 200)
    assert.equal(
      harness.links[0].calls.some(call => call.includes('SendTransaction')),
      false
    )
  } finally {
    release(ok())
    await warming
  }
  assert.equal((await broadcast).status, 200)
  assert.equal(harness.links[0].calls.filter(call => call.includes('SendTransaction')).length, 1)
})

test('a ready tunnel carries a repeatable request without checking its destination first', async () => {
  const read = origin => ({ url: `${origin}/rpc`, method: 'POST', headers: [], body: null })
  const harness = createHarness(request => {
    if (request.url.startsWith(OTHER)) throw new Error('TLS handshake rejected')
    return ok()
  })
  await harness.supervisor.fetch(read(NODE), undefined, false)
  assert.deepEqual(harness.links[0].calls, [
    `setup@${TIMEOUTS.setup}`,
    `POST ${NODE}/rpc@${TIMEOUTS.fetch}`
  ])

  const third = 'https://third.example'
  await harness.supervisor.fetch(read(third), undefined, false)
  assert.equal(harness.links[0].calls.at(-1), `POST ${third}/rpc@${TIMEOUTS.fetch}`)
  assert.equal(
    harness.links[0].calls.some(call => call.startsWith(`GET ${third}`)),
    false
  )

  // A destination this exit cannot reach fails its own request and leaves the tunnel in place.
  await assert.rejects(
    harness.supervisor.fetch(read(OTHER), undefined, false),
    /TLS handshake rejected/
  )
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, false)

  // A request that must not be repeated is still proven first.
  const fourth = 'https://fourth.example'
  await harness.supervisor.fetch(send(fourth))
  assert.deepEqual(harness.links[0].calls.slice(-2), [
    `GET ${fourth}/@${TIMEOUTS.check}`,
    `POST ${fourth}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])

  // Once the tunnel went quiet, even a repeatable request waits for the brief check.
  harness.time += FRESH_MS + 1
  const fifth = 'https://fifth.example'
  await harness.supervisor.fetch(read(fifth), undefined, false)
  assert.deepEqual(harness.links[0].calls.slice(-2), [
    `GET ${fifth}/@${TIMEOUTS.check}`,
    `POST ${fifth}/rpc@${TIMEOUTS.fetch}`
  ])
})

test('an unreachable destination does not reset a tunnel that just served another one', async () => {
  const harness = createHarness(request => {
    if (request.url.startsWith(OTHER)) throw new Error('TLS handshake rejected')
    return ok()
  })
  await harness.supervisor.fetch(send(NODE))
  await assert.rejects(
    harness.supervisor.fetch(send(OTHER)),
    /Private broadcast network unavailable: TLS handshake rejected/
  )
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, false)
  assert.equal(harness.links[0].calls.filter(call => call.startsWith(`GET ${OTHER}`)).length, 1)

  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 1)
})

test('a destination that rejects the connection keeps the tunnel and is left alone for a while', async () => {
  const harness = createHarness(request => {
    if (request.url.startsWith(OTHER)) {
      throw new Error('Private broadcast destination rejected the connection: fatal alert')
    }
    return ok()
  })
  const unsent =
    /Private broadcast network unavailable: Private broadcast destination rejected the connection/
  // No other destination has answered, so only the rejection itself spares the tunnel.
  await assert.rejects(harness.supervisor.fetch(send(OTHER)), unsent)
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, false)

  // Asked again it fails unsent without another check, and prewarming passes it over.
  await assert.rejects(harness.supervisor.fetch(send(OTHER)), unsent)
  await harness.supervisor.prewarm([OTHER, NODE])
  assert.equal((await harness.supervisor.fetch(send(NODE))).status, 200)
  assert.equal(harness.links.length, 1)
  assert.deepEqual(
    harness.links[0].calls.filter(call => call.includes(OTHER)),
    [`GET ${OTHER}/@${TIMEOUTS.check}`]
  )

  // Once the memory lapses the destination is checked again.
  harness.time += REJECTION_MEMORY_MS + 1
  harness.respond = () => ok()
  assert.equal((await harness.supervisor.fetch(send(OTHER))).status, 200)
  assert.equal(harness.links.length, 1)
})

test('a request is not failed by another destination that cannot be reached', async () => {
  const harness = createHarness(request => {
    if (request.url.startsWith(OTHER)) throw new Error('TLS handshake rejected')
    return ok()
  })
  const unreachable = assert.rejects(
    harness.supervisor.fetch(send(OTHER)),
    /Private broadcast network unavailable/
  )
  const response = await harness.supervisor.fetch(send(NODE))
  await unreachable
  assert.equal(response.status, 200)
  // Only tunnels that failed the other destination's check were discarded.
  assert.equal(harness.links.at(-1).closed, false)
  assert.ok(
    harness.links.at(-1).calls.includes(`POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`)
  )
})

test('a failing destination check does not interrupt a request already in the tunnel', async () => {
  let releaseRequest
  const requestGate = new Promise(resolve => {
    releaseRequest = resolve
  })
  const harness = createHarness(async request => {
    if (request.url.startsWith(OTHER)) {
      // The check fails only after the first destination is no longer recently proven.
      harness.time += FRESH_MS + 1
      throw new Error('Private tunnel fetch timed out')
    }
    if (!isProbe(request)) await requestGate
    return ok()
  })
  const inFlight = harness.supervisor.fetch(send(NODE))
  while (!harness.links[0]?.calls.some(call => call.startsWith('POST'))) {
    await new Promise(resolve => setImmediate(resolve))
  }
  await assert.rejects(
    harness.supervisor.fetch(send(OTHER)),
    /Private broadcast network unavailable/
  )
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, false)

  releaseRequest()
  assert.equal((await inFlight).status, 200)
})

test('a request withdrawn while the tunnel was being built is never sent', async () => {
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const harness = createHarness(async request => {
    if (isProbe(request)) await gate
    return ok()
  })
  const withdrawn = new AbortController()
  const request = harness.supervisor.fetch(send(NODE), withdrawn.signal)
  const rejected = assert.rejects(request, /^Error: Private broadcast network unavailable/)
  while (harness.links.length === 0 || harness.links[0].calls.length < 2) {
    await new Promise(resolve => setImmediate(resolve))
  }
  // The Worker gave up (its own deadline passed) before the tunnel was ready.
  withdrawn.abort()
  release()
  await rejected
  assert.ok(!harness.links[0].calls.some(call => call.startsWith('POST')))
  // The tunnel that finished building serves the retry at once.
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 1)
})

test('a request withdrawn behind another destination check starts no check of its own', async () => {
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const harness = createHarness(async request => {
    if (isProbe(request) && request.url.startsWith(NODE)) await gate
    return ok()
  })
  const first = harness.supervisor.fetch(send(NODE))
  const withdrawn = new AbortController()
  const queued = harness.supervisor.fetch(send(OTHER), withdrawn.signal)
  const rejected = assert.rejects(queued, /^Error: Private broadcast network unavailable/)
  while (harness.links.length === 0 || harness.links[0].calls.length < 2) {
    await new Promise(resolve => setImmediate(resolve))
  }
  // The caller moved on to its next node while the tunnel was still proving the first one.
  withdrawn.abort()
  await rejected
  release()
  assert.equal((await first).status, 200)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!harness.links[0].calls.some(call => call.includes(OTHER)))

  // A request that still waits for that destination gets its check.
  await harness.supervisor.fetch(send(OTHER))
  assert.deepEqual(harness.links[0].calls.slice(-2), [
    `GET ${OTHER}/@${TIMEOUTS.check}`,
    `POST ${OTHER}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])
})

test('a request with a bounded wait fails unsent while the build goes on for the retry', async () => {
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const harness = createHarness(async request => {
    if (isProbe(request)) await gate
    return ok()
  })
  let sent = 0
  const onSent = () => (sent += 1)
  await assert.rejects(
    harness.supervisor.fetch(send(NODE), undefined, true, { limitMs: 5, onSent }),
    /^Error: Private broadcast network unavailable: Private tunnel timed out/
  )
  assert.equal(sent, 0)
  assert.ok(!harness.links[0].calls.some(call => call.startsWith('POST')))
  assert.equal(harness.links[0].closed, false)

  release()
  // The build outlived the wait, so the same tunnel carries the retry.
  await harness.supervisor.fetch(send(NODE), undefined, true, { onSent })
  assert.equal(sent, 1)
  assert.equal(harness.links.length, 1)
})

test('a failed request does not interrupt another request in the same tunnel', async () => {
  let releaseRequest
  const requestGate = new Promise(resolve => {
    releaseRequest = resolve
  })
  const harness = createHarness(async request => {
    if (isProbe(request)) return ok()
    if (request.url.startsWith(OTHER)) throw new Error('Private tunnel fetch timed out')
    await requestGate
    return ok()
  })
  const inFlight = harness.supervisor.fetch(send(NODE))
  while (!harness.links[0]?.calls.some(call => call.startsWith(`POST ${NODE}`))) {
    await new Promise(resolve => setImmediate(resolve))
  }
  await assert.rejects(harness.supervisor.fetch(send(OTHER)), /Private tunnel fetch timed out/)
  assert.equal(harness.links[0].closed, false)

  releaseRequest()
  assert.equal((await inFlight).status, 200)
  assert.equal(harness.links.length, 1)
  // The destination that failed must prove itself again before its next request.
  await assert.rejects(harness.supervisor.fetch(send(OTHER)), /Private tunnel fetch timed out/)
  assert.equal(
    harness.links[0].calls.filter(call => call === `GET ${OTHER}/@${TIMEOUTS.check}`).length,
    2
  )
})

test('a request after a close starts its own tunnel instead of joining the stopped build', async () => {
  const harness = createHarness()
  let release
  harness.opening = new Promise(resolve => {
    release = resolve
  })
  const stopped = harness.supervisor.prewarm([NODE])
  await new Promise(resolve => setImmediate(resolve))
  harness.supervisor.close()
  harness.opening = null

  const response = await harness.supervisor.fetch(send(NODE))
  assert.equal(response.status, 200)
  release()
  await stopped
  assert.equal(harness.links.filter(link => !link.closed).length, 1)
})

test('a tunnel whose page disappeared is rebuilt', async () => {
  const harness = createHarness()
  await harness.supervisor.fetch(send(NODE))
  harness.links[0].alive = false
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 2)
  assert.equal(harness.links[0].closed, true)
})

test('concurrent requests share one tunnel build', async () => {
  const harness = createHarness()
  await Promise.all([
    harness.supervisor.fetch(send(NODE)),
    harness.supervisor.fetch(send(NODE)),
    harness.supervisor.fetch(send(OTHER))
  ])
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].calls.filter(call => call.startsWith('setup')).length, 1)
  assert.equal(harness.links[0].calls.filter(call => call.startsWith(`GET ${NODE}`)).length, 1)
  assert.equal(harness.links[0].calls.filter(call => call.startsWith(`GET ${OTHER}`)).length, 1)
})

test('prewarming proves destinations ahead of the first request and never rejects', async () => {
  const harness = createHarness(request => {
    if (request.url.startsWith(OTHER)) throw new Error('TLS handshake rejected')
    return ok()
  })
  await harness.supervisor.prewarm([NODE, OTHER, 'not a url'])
  assert.equal(harness.links.length, 1)
  assert.deepEqual(harness.links[0].calls, [
    `setup@${TIMEOUTS.setup}`,
    `GET ${NODE}/@${TIMEOUTS.check}`,
    `GET ${OTHER}/@${TIMEOUTS.check}`
  ])

  await harness.supervisor.fetch(send(NODE))
  assert.deepEqual(harness.links[0].calls.slice(3), [
    `POST ${NODE}/svc/SendTransaction@${TIMEOUTS.fetch}`
  ])
})

test('closing drops the tunnel and stops an unfinished build instead of rebuilding', async () => {
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const harness = createHarness(async () => {
    await gate
    return ok()
  })
  const request = harness.supervisor.fetch(send(NODE))
  const rejected = assert.rejects(request, /Private broadcast network was reset/)
  // Let the build reach its destination check, then close as the user turns routing off.
  while (harness.links.length === 0 || harness.links[0].calls.length < 2) {
    await new Promise(resolve => setImmediate(resolve))
  }
  harness.supervisor.close()
  await rejected
  release()
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, true)

  // A later request starts from a fresh tunnel.
  await harness.supervisor.fetch(send(NODE))
  assert.equal(harness.links.length, 2)
})

test('a tunnel that finishes opening after a close is discarded', async () => {
  const harness = createHarness()
  let release
  harness.opening = new Promise(resolve => {
    release = resolve
  })
  const prewarm = harness.supervisor.prewarm([NODE])
  await new Promise(resolve => setImmediate(resolve))
  harness.supervisor.close()
  harness.opening = null
  release()
  await prewarm
  assert.equal(harness.links.length, 1)
  assert.equal(harness.links[0].closed, true)
  assert.deepEqual(harness.links[0].calls, [])
})
