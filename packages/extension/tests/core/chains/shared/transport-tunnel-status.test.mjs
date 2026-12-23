import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createTransportTunnelStatusReporter,
  IDLE_TRANSPORT_TUNNEL_STATUS,
  TRANSPORT_CONNECTING_NOTICE_DELAY_MS,
  TRANSPORT_FAILURE_NOTICE_MS,
  transportTunnelNotice,
  parseTransportTunnelStatus
} from '../../../../src/core/transport/tunnel-status.ts'

function createReporter() {
  const reports = []
  const clock = { time: 1_000 }
  const reporter = createTransportTunnelStatusReporter({
    now: () => clock.time,
    publish: status => reports.push(status)
  })
  return { reporter, reports, clock, last: () => reports.at(-1) }
}

/** A request whose test decides when it enters the tunnel and how it ends. */
function pendingRequest(reporter, repeatable = true) {
  const request = {}
  request.done = reporter.track(sent => {
    request.sent = sent
    return new Promise((resolve, reject) => {
      request.answer = resolve
      request.fail = message => reject(new Error(message))
    })
  }, repeatable)
  request.done.catch(() => undefined)
  return request
}

test('reports connecting only while a request is waiting for the tunnel', async () => {
  const { reporter, reports, clock } = createReporter()
  const first = pendingRequest(reporter)
  clock.time = 2_000
  const second = pendingRequest(reporter)
  // The wait is counted from the first request still waiting.
  assert.deepEqual(reports, [{ connectingSince: 1_000, failedAt: null }])

  first.sent()
  assert.equal(reports.length, 1)
  second.sent()
  assert.deepEqual(reports.at(-1), IDLE_TRANSPORT_TUNNEL_STATUS)

  first.answer('ok')
  second.answer('ok')
  assert.deepEqual(await Promise.all([first.done, second.done]), ['ok', 'ok'])
  assert.equal(reports.length, 2)
})

test('records a failure only when trying again or disabling private routing is the remedy', async () => {
  for (const [message, repeatable, failed] of [
    ['Private broadcast network unavailable: exit unreachable', false, true],
    ['Private tunnel fetch timed out', true, true],
    // A broadcast that was sent may have arrived; its own flow reports it.
    ['Private broadcast did not complete: Private tunnel fetch timed out', false, false],
    // Turning private routing off resets the tunnel under its requests.
    ['Private broadcast network unavailable: Private broadcast network was reset', true, false],
    // The tunnel carried the destination's own answer.
    [
      'Private broadcast network unavailable: Private broadcast destination rejected the connection',
      true,
      false
    ]
  ]) {
    const { reporter, last } = createReporter()
    const request = pendingRequest(reporter, repeatable)
    request.fail(message)
    await assert.rejects(request.done, { message })
    assert.deepEqual(last(), { connectingSince: null, failedAt: failed ? 1_000 : null }, message)

    // An answered request clears the failure.
    const next = pendingRequest(reporter)
    next.sent()
    next.answer('ok')
    await next.done
    assert.deepEqual(last(), IDLE_TRANSPORT_TUNNEL_STATUS, message)
  }
})

test('a reset forgets the requests that began before it', async () => {
  const { reporter, reports, last } = createReporter()
  const request = pendingRequest(reporter)
  reporter.reset()
  assert.deepEqual(last(), IDLE_TRANSPORT_TUNNEL_STATUS)

  request.fail('Private broadcast network unavailable: exit unreachable')
  await assert.rejects(request.done)
  assert.equal(reports.length, 2)
})

test('the notice shows a slow connection, then a failure until it ages out or is dismissed', () => {
  const connecting = { connectingSince: 1_000, failedAt: 500 }
  const shownAt = 1_000 + TRANSPORT_CONNECTING_NOTICE_DELAY_MS
  assert.deepEqual(transportTunnelNotice(connecting, shownAt - 1), {
    kind: null,
    nextChangeAt: shownAt
  })
  // A new attempt under way outranks the earlier failure.
  assert.equal(transportTunnelNotice(connecting, shownAt).kind, 'connecting')

  const failed = { connectingSince: null, failedAt: 1_000 }
  const hiddenAt = 1_000 + TRANSPORT_FAILURE_NOTICE_MS
  assert.deepEqual(transportTunnelNotice(failed, 1_000), { kind: 'failed', nextChangeAt: hiddenAt })
  assert.equal(transportTunnelNotice(failed, hiddenAt).kind, null)
  assert.equal(transportTunnelNotice(failed, 1_000, 1_000).kind, null)
  // A later failure shows again after an earlier one was dismissed.
  assert.equal(transportTunnelNotice({ ...failed, failedAt: 2_000 }, 2_000, 1_000).kind, 'failed')

  // An unreadable report never raises a notice.
  for (const report of [undefined, 'failed', { connectingSince: '1', failedAt: null }]) {
    assert.deepEqual(parseTransportTunnelStatus(report), IDLE_TRANSPORT_TUNNEL_STATUS)
  }
})
