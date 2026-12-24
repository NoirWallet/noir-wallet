import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import {
  hasStrippedConsoleCode,
  productionConsoleDrop,
  stripProductionConsole
} from '../../../scripts/lib/build-console.mjs'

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

test('keeps console.error calls and callbacks while stripping production debug output', async context => {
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
