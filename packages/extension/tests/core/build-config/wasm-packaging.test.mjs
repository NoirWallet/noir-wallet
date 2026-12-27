import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PINNED_ZCASH_ABI_VERSION,
  PINNED_ZCASH_CAPABILITIES,
  PINNED_ZCASH_SOURCE_COMMIT
} from '../../../src/infrastructure/zcash/pinned-wasm.ts'
import {
  PINNED_MULTICHAIN_ABI_VERSION,
  PINNED_MULTICHAIN_CAPABILITIES,
  PINNED_MULTICHAIN_SOURCE_COMMIT
} from '../../../src/infrastructure/keyring/multichain/pinned-wasm-engine.ts'
import {
  hashWasmPackage,
  inspectWasmBindgenPackage,
  parseWasmIntegrityManifest,
  verifyWasmPackageIntegrity
} from '../../../../../scripts/lib/wasm-package-integrity.mjs'

const extensionDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const zcashPackageDir = path.join(extensionDir, 'src/lib/wasm-pkg')
const integrityPath = path.join(zcashPackageDir, 'wasm-integrity.json')
const multichainPackageDir = path.join(extensionDir, 'src/infrastructure/generated/wasm/multichain')
const { sourceCommit: zcashCommit } = JSON.parse(
  await readFile(path.resolve(extensionDir, '../../scripts/zcash-wasm-source.lock.json'), 'utf8')
)

function classifyArtifact(relativePath) {
  if (relativePath === 'package.json') return 'metadata'
  if (relativePath === 'zcash_wallet_wasm.js') return 'loader'
  if (relativePath === 'zcash_wallet_wasm.d.ts') return 'types'
  if (relativePath === 'zcash_wallet_wasm_bg.wasm') return 'binary'
  if (relativePath === 'zcash_wallet_wasm_bg.wasm.d.ts') {
    return 'binary-types'
  }
  return 'support'
}

test.describe('WASM package integrity', () => {
  test('verifies exact files, byte lengths and hashes against a strict manifest', async () => {
    const artifacts = await hashWasmPackage(zcashPackageDir, classifyArtifact)
    const manifest = {
      schemaVersion: 1,
      engine: 'zcash',
      packageVersion: '0.1.0',
      abiVersion: 'test-only-v1',
      sourceCommit: 'a'.repeat(40),
      artifacts
    }

    await expect(verifyWasmPackageIntegrity(zcashPackageDir, manifest)).resolves.toMatchObject({
      engine: 'zcash',
      artifacts
    })
    const tampered = {
      ...manifest,
      artifacts: manifest.artifacts.map((artifact, index) =>
        index === 0 ? { ...artifact, sha256: '0'.repeat(64) } : artifact
      )
    }
    await expect(verifyWasmPackageIntegrity(zcashPackageDir, tampered)).rejects.toThrow(
      /integrity mismatch/
    )
  })

  test('rejects incomplete, open-ended and untraceable manifests', () => {
    const base = {
      schemaVersion: 1,
      engine: 'multichain',
      packageVersion: '1.0.0',
      abiVersion: 'v1',
      sourceCommit: 'b'.repeat(40),
      artifacts: [
        {
          path: 'wallet.js',
          role: 'loader',
          bytes: 1,
          sha256: '1'.repeat(64)
        },
        {
          path: 'wallet.d.ts',
          role: 'types',
          bytes: 1,
          sha256: '2'.repeat(64)
        },
        {
          path: 'wallet.wasm',
          role: 'binary',
          bytes: 1,
          sha256: '3'.repeat(64)
        }
      ]
    }

    expect(parseWasmIntegrityManifest(base).engine).toBe('multichain')
    expect(() => parseWasmIntegrityManifest({ ...base, sourceCommit: 'short' })).toThrow(
      /full lowercase Git commit/
    )
    expect(() => parseWasmIntegrityManifest({ ...base, unexpected: true })).toThrow(/invalid keys/)
    expect(() =>
      parseWasmIntegrityManifest({
        ...base,
        artifacts: base.artifacts.filter(artifact => artifact.role !== 'binary')
      })
    ).toThrow(/missing role: binary/)
  })

  test('parses a pinned build and sorted product capability manifest', () => {
    const manifest = parseWasmIntegrityManifest({
      schemaVersion: 2,
      engine: 'multichain',
      packageVersion: '0.1.0',
      abiVersion: 'wallet-engine-eb6c106-v2',
      sourceRepository: 'https://github.com/NoirWallet/multichain-wallet-wasm.git',
      sourceCommit: 'c'.repeat(40),
      build: {
        rustToolchain: '1.96.1',
        wasmPack: '0.14.0',
        wasmBindgen: '0.2.126',
        llvm: '22.1.4',
        target: 'web'
      },
      capabilities: ['account.bitcoin.derive', 'account.evm.derive'],
      artifacts: [
        { path: 'wallet.js', role: 'loader', bytes: 1, sha256: '1'.repeat(64) },
        { path: 'wallet.d.ts', role: 'types', bytes: 1, sha256: '2'.repeat(64) },
        { path: 'wallet.wasm', role: 'binary', bytes: 1, sha256: '3'.repeat(64) }
      ]
    })

    expect(manifest.capabilities).toEqual(['account.bitcoin.derive', 'account.evm.derive'])
    expect(() =>
      parseWasmIntegrityManifest({
        ...manifest,
        capabilities: ['account.evm.derive', 'account.bitcoin.derive']
      })
    ).toThrow(/sorted stable identifiers/)

    const zcashManifest = parseWasmIntegrityManifest({
      ...manifest,
      schemaVersion: 3,
      engine: 'zcash',
      abiVersion: 'zcash-wallet-5d45306-v1',
      sourceRepository: 'https://github.com/NoirWallet/zcash-wallet-wasm.git',
      build: {
        ...manifest.build,
        rustToolchain: 'nightly-2025-07-15',
        wasmBindgen: '0.2.122',
        wasmOpt: '117',
        prettier: '3.8.0'
      },
      capabilities: ['account.zcash.derive', 'zcash.transaction.sign']
    })
    expect(zcashManifest).toMatchObject({
      schemaVersion: 3,
      engine: 'zcash',
      build: { wasmOpt: '117', prettier: '3.8.0' }
    })
    expect(() =>
      parseWasmIntegrityManifest({
        ...zcashManifest,
        build: { ...zcashManifest.build, prettier: undefined }
      })
    ).toThrow(/prettier must be a non-empty string/)
  })

  test('verifies the pinned Zcash and Multichain packages', async () => {
    const inspection = await inspectWasmBindgenPackage(zcashPackageDir, 'zcash_wallet_wasm')
    const multichainInspection = await inspectWasmBindgenPackage(
      multichainPackageDir,
      'wallet_wasm'
    )
    const zcashManifest = JSON.parse(await readFile(integrityPath, 'utf8'))
    const multichainManifest = JSON.parse(
      await readFile(path.join(multichainPackageDir, 'wasm-integrity.json'), 'utf8')
    )

    expect(inspection).toMatchObject({
      packageName: 'zcash-wallet-wasm',
      binaryHasWasmMagic: true,
      loaderReferencesBinary: true,
      missingTypeExports: [],
      missingSupportImports: [],
      hasAbiVersionApi: false,
      hasCapabilitiesApi: false
    })
    expect(inspection.packageFiles).toEqual(
      expect.arrayContaining([
        'zcash_wallet_wasm.js',
        'zcash_wallet_wasm.d.ts',
        'zcash_wallet_wasm_bg.wasm'
      ])
    )
    expect(multichainInspection).toMatchObject({
      packageName: 'wallet-wasm',
      binaryHasWasmMagic: true,
      loaderReferencesBinary: true,
      missingTypeExports: [],
      missingSupportImports: []
    })
    expect(PINNED_ZCASH_SOURCE_COMMIT).toBe(zcashCommit)
    expect(PINNED_ZCASH_ABI_VERSION).toBe(`zcash-wallet-${zcashCommit.slice(0, 7)}-v1`)
    await expect(verifyWasmPackageIntegrity(zcashPackageDir, zcashManifest)).resolves.toMatchObject(
      {
        schemaVersion: 3,
        engine: 'zcash',
        abiVersion: PINNED_ZCASH_ABI_VERSION,
        sourceCommit: PINNED_ZCASH_SOURCE_COMMIT,
        capabilities: PINNED_ZCASH_CAPABILITIES,
        build: { wasmOpt: '117', prettier: '3.8.0' }
      }
    )
    expect(zcashManifest.capabilities).toContain('credential.validate-12')
    expect(zcashManifest.capabilities).not.toContain('credential.create-12')
    expect(zcashManifest.capabilities).toContain('zcash.bonsai.interruptible-receive')
    expect(zcashManifest.capabilities).toContain('zcash.bonsai.mainnet')
    expect(zcashManifest.capabilities).toContain('zcash.bonsai.testnet')
    expect(zcashManifest.capabilities).toContain('zcash.message.bonsai.sign')
    expect(zcashManifest.capabilities).toContain('zcash.sync.interruptible-batch')
    expect(zcashManifest.capabilities).toContain('zcash.lightwalletd.failover')
    expect(zcashManifest.capabilities).toContain('zcash.transaction.parallel-broadcast')
    expect(zcashManifest.capabilities).toContain('zcash.mempool.scan')
    await expect(
      verifyWasmPackageIntegrity(multichainPackageDir, multichainManifest)
    ).resolves.toMatchObject({
      schemaVersion: 2,
      engine: 'multichain',
      abiVersion: PINNED_MULTICHAIN_ABI_VERSION,
      sourceCommit: PINNED_MULTICHAIN_SOURCE_COMMIT,
      capabilities: PINNED_MULTICHAIN_CAPABILITIES
    })
  })
})
