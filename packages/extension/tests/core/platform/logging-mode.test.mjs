import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { logger } from '../../../src/lib/logger.ts'

describe('Wallet logging', () => {
  it('prints raw production errors once per origin and forwards only redacted records', async t => {
    const runtimeMessages = []
    const workerMessages = []
    const postMessage = message => workerMessages.push(message)
    const globals = {
      __DEBUG_LOGS__: false,
      __BUILD_CHANNEL__: 'production',
      chrome: {
        runtime: {
          async sendMessage(message) {
            runtimeMessages.push(message)
            if (message.type === 'FORWARD_WALLET_LOG') throw new Error('background disconnected')
          }
        }
      },
      self: { postMessage },
      postMessage
    }
    for (const [key, value] of Object.entries(globals)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else Reflect.deleteProperty(globalThis, key)
      })
    }
    const runtime = await import('../../../src/lib/logger.ts?production-logging')
    const consoleError = t.mock.method(console, 'error', () => {})
    const consoleWarn = t.mock.method(console, 'warn', () => {})
    const error = new Error('provider rejected', { cause: new Error('password=synthetic-secret') })
    runtime.logger.error('wallet action failed', undefined, undefined, error)
    runtime.offscreenError('offscreen action failed', error)
    runtime.installWorkerLogForwarding(() => 'synthetic-wallet')
    console.error(error)
    runtime.offscreenWarn('offscreen warning', 'synthetic-wallet')
    await Promise.resolve()

    const errorCalls = consoleError.mock.calls.map(call => call.arguments)
    assert.deepEqual(errorCalls, [
      ['[Log]', 'wallet action failed', error],
      ['[Offscreen]', 'offscreen action failed', error],
      [error]
    ])
    for (const args of errorCalls) assert.equal(args.at(-1), error)
    assert.equal(consoleWarn.mock.callCount(), 0)
    assert.equal(runtimeMessages.length, 3)
    assert.equal(workerMessages.length, 1)
    for (const message of [runtimeMessages[0].entry, runtimeMessages[1].entry, workerMessages[0]]) {
      assert.equal(message.level, 'error')
      assert.match(message.message, /provider rejected/)
      assert.doesNotMatch(message.message, /synthetic-secret/)
    }
  })

  it('redacts console and persisted diagnostics while retaining the debug console gate', async t => {
    const recorded = Promise.withResolvers()
    const info = t.mock.method(console, 'info', () => {})
    logger.configureDiagnostics(async entry => recorded.resolve(entry))
    try {
      logger.info('password=hunter2 address=u1' + 'a'.repeat(70))
      assert.doesNotMatch((await recorded.promise).message, /hunter2|u1a{70}/)
      assert.equal(info.mock.callCount(), 1)
      assert.doesNotMatch(info.mock.calls[0].arguments.join(' '), /hunter2|u1a{70}/)
    } finally {
      logger.configureDiagnostics(null)
    }
  })
})
