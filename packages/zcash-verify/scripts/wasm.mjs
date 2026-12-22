import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { hashWasmPackage } from '../../../scripts/lib/wasm-package-integrity.mjs'

const source = resolve('../zcash-wallet-wasm')
const destination = resolve('wasm')
const manifestPath = join(destination, 'wasm-integrity.json')
const roles = {
  'package.json': 'metadata',
  'zcash_verify.js': 'loader',
  'zcash_verify.d.ts': 'types',
  'zcash_verify_bg.wasm': 'binary',
  'zcash_verify_bg.wasm.d.ts': 'binary-types'
}

function git(...args) {
  return execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trimEnd()
}

async function checkoutSnapshot() {
  assert.equal(git('rev-parse', '--show-toplevel'), source, 'Expected the separate Rust checkout')
  const head = git('rev-parse', 'HEAD')
  const changes = git('diff', '--no-renames', '--name-only', '-z', head)
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
  const paths = (changes + untracked).split('\0').filter(Boolean).sort()
  const uncommitted = []
  for (const path of paths) {
    const file = join(source, path)
    const stat = await lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!stat) {
      uncommitted.push({ path, deleted: true })
      continue
    }
    assert.ok(stat.isFile(), `Unsupported source entry: ${path}`)
    const sha256 = createHash('sha256')
      .update(await readFile(file))
      .digest('hex')
    uncommitted.push({ path, sha256 })
  }
  return { repository: 'NoirWallet/zcash-wallet-wasm', head, uncommitted }
}

async function inspect(directory) {
  const artifacts = await hashWasmPackage(directory, path => roles[path] ?? 'support')
  for (const role of ['loader', 'binary', 'types', 'binary-types']) {
    assert.ok(
      artifacts.some(artifact => artifact.role === role),
      `Missing verifier ${role}`
    )
  }
  const binary = await readFile(join(directory, 'zcash_verify_bg.wasm'))
  const module = await WebAssembly.compile(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [], 'Expected self-contained WASM')
  const api = WebAssembly.Module.exports(module)
    .filter(entry => entry.kind === 'function' && !entry.name.startsWith('__'))
    .map(entry => entry.name)
  assert.deepEqual(api, ['verify_message_with_bonsai'], 'Expected a verification-only WASM module')
  return artifacts
}

if (process.argv.includes('--sync')) {
  const directory = join(source, 'pkg-verify')
  const checkoutAtImport = await checkoutSnapshot()
  const artifacts = await inspect(directory)
  await mkdir(destination, { recursive: true })
  for (const { path } of artifacts) {
    const output = join(destination, path)
    await mkdir(dirname(output), { recursive: true })
    await copyFile(join(directory, path), output)
  }
  assert.deepEqual(await inspect(destination), artifacts)
  const manifest = {
    schemaVersion: 1,
    checkoutAtImport,
    buildCommand: 'make build-verify-wasm',
    sourceToBinaryVerified: false,
    artifacts
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
} else {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(manifest.schemaVersion, 1)
  assert.match(manifest.checkoutAtImport.head, /^[a-f0-9]{40}$/)
  assert.deepEqual(
    await inspect(destination),
    manifest.artifacts,
    'WASM package integrity mismatch'
  )
}
