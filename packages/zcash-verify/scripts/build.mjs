import { copyFile } from 'node:fs/promises'
import { build } from 'tsup'

await build({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  target: 'es2020',
  external: ['./bonsai.js'],
  clean: true,
  dts: true
})
await build({
  entry: ['src/bonsai.ts'],
  format: ['esm'],
  target: 'es2020',
  platform: 'browser',
  loader: { '.wasm': 'binary' }
})
await copyFile('wasm/wasm-integrity.json', 'dist/wasm-integrity.json')
await copyFile('../sdk/LICENSE', 'dist/LICENSE-SDK')
await copyFile('../../LICENSE', 'dist/LICENSE')
