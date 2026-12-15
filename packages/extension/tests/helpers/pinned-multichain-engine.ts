import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  initSync,
  WalletEngine
} from '../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js'

const PACKAGE = new URL('../../src/infrastructure/generated/wasm/multichain/', import.meta.url)

/**
 * The pinned multichain WASM engine, loaded in Node after the integrity check the Worker makes.
 * Its manifest's capabilities are the ones the Worker runs with.
 */
export async function loadPinnedMultichainEngine(): Promise<{
  readonly engine: WalletEngine
  readonly capabilities: readonly string[]
}> {
  const manifest = JSON.parse(await readFile(new URL('wasm-integrity.json', PACKAGE), 'utf8'))
  const binary = manifest.artifacts.find(
    (artifact: { path: string }) => artifact.path === 'wallet_wasm_bg.wasm'
  )
  const bytes = await readFile(new URL('wallet_wasm_bg.wasm', PACKAGE))
  if (
    bytes.byteLength !== binary.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== binary.sha256
  ) {
    throw new Error('The pinned multichain WASM binary does not match its manifest')
  }
  initSync({ module: bytes })
  return { engine: new WalletEngine(), capabilities: manifest.capabilities }
}
