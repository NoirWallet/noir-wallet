import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { logger } from '../../../src/lib/logger.ts'
import { resolveHistoryApiOrigin } from '../../../scripts/lib/extension-build-config.ts'
import {
  hasStrippedConsoleCode,
  productionConsoleDrop,
  stripProductionConsole
} from '../../../scripts/lib/build-console.mjs'

const describe = it.describe

const viteConfigSource = readFileSync(new URL('../../../vite.config.ts', import.meta.url), 'utf-8')
const workflowSource = readFileSync(
  new URL('../../../../../.github/workflows/extension-ci.yml', import.meta.url),
  'utf-8'
)
const historyWorkerSource = readFileSync(
  new URL('../../../../evm-history-worker/src/index.ts', import.meta.url),
  'utf-8'
)
const historyWorkerConfig = JSON.parse(
  readFileSync(new URL('../../../../evm-history-worker/wrangler.json', import.meta.url), 'utf-8')
)

async function buildDiagnosticFixture(context, source) {
  const root = await mkdtemp(path.join(tmpdir(), 'noir-build-diagnostics-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const entry = path.join(root, 'entry.ts')
  await writeFile(entry, source)
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [stripProductionConsole()],
    esbuild: { drop: productionConsoleDrop },
    build: {
      minify: 'esbuild',
      write: false,
      lib: { entry, name: 'DiagnosticFixture', formats: ['iife'] }
    }
  })
  const bundle = Array.isArray(result) ? result[0] : result
  const chunk = bundle.output.find(output => output.type === 'chunk')
  assert.ok(chunk)
  return chunk
}

describe('Build-channel logging', () => {
  it('keeps console.error calls and callbacks while stripping production debug output', async context => {
    const chunk = await buildDiagnosticFixture(
      context,
      `
      export async function report(error) {
        console.debug('debug')
        console.info('info')
        console.warn('warn')
        console.log('log')
        const bound = console.info.bind(console)
        bound('bound info')
        const forwarded = { warn: console.warn }
        forwarded.warn('forwarded warning')
        debugger
        globalThis.console.error('qualified', error)
        await Promise.reject(error).catch(console.error)
        await Promise.reject('caught warning').catch(console.warn)
        return console.debug('returned debug')
      }
    `
    )
    const output = []
    const error = new Error('operation failed', { cause: new Error('provider rejected') })
    const console = Object.fromEntries(
      ['debug', 'info', 'warn', 'log', 'error'].map(level => [
        level,
        (...args) => output.push([level, ...args])
      ])
    )
    assert.equal(
      await runInNewContext(`${chunk.code}\nDiagnosticFixture.report(error)`, { console, error }),
      undefined
    )
    assert.deepEqual(output, [
      ['error', 'qualified', error],
      ['error', error]
    ])
    for (const args of output) assert.equal(args.at(-1), error)
    assert.equal(hasStrippedConsoleCode(chunk.code, chunk.fileName), false)
  })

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

  it('uses the deployed EVM history proxy by default in every build channel', () => {
    for (const channel of ['development', 'beta', 'production']) {
      for (const configured of [undefined, '', '  ']) {
        assert.equal(
          resolveHistoryApiOrigin(configured, channel),
          'https://history-proxy.zknoir.com'
        )
      }
    }
  })

  it('accepts a canonical HTTPS override and local development history proxies', () => {
    assert.equal(
      resolveHistoryApiOrigin(' https://custom-history.example/ ', 'production'),
      'https://custom-history.example'
    )
    assert.equal(
      resolveHistoryApiOrigin('http://localhost:8799/', 'development'),
      'http://localhost:8799'
    )
    assert.equal(
      resolveHistoryApiOrigin('https://custom-history.example/', 'beta'),
      'https://custom-history.example'
    )
  })

  it('rejects credentials, paths, queries and unsafe history proxy origins', () => {
    for (const configured of [
      'not-a-url',
      'http://localhost:8799',
      'http://history.example',
      'https://key@history.example',
      'https://history.example/api',
      'https://history.example?key=private',
      'https://history.example#fragment'
    ]) {
      assert.throws(() => resolveHistoryApiOrigin(configured, 'production'))
    }
    assert.throws(() => resolveHistoryApiOrigin('http://history.example', 'development'))
    assert.throws(() => resolveHistoryApiOrigin('http://localhost:8799', 'beta'))
  })

  it('keeps the upstream history key server-side and rate limits the public proxy', () => {
    assert.ok(historyWorkerSource.includes('ANKR_API_KEYS: string'))
    assert.ok(historyWorkerSource.includes('HISTORY_RATE_LIMITER: RateLimit'))
    assert.ok(historyWorkerSource.includes("request.headers.get('CF-Connecting-IP')"))
    assert.ok(
      historyWorkerConfig.ratelimits.some(binding => binding.name === 'HISTORY_RATE_LIMITER')
    )
    assert.ok(!viteConfigSource.includes('ANKR_API_KEY'))
    assert.ok(!workflowSource.includes('ANKR_API_KEY'))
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
