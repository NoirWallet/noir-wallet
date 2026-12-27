import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectLedgerDependencyNotices } from './lib/ledger-dependency-notices.mjs'
import { hasStrippedConsoleCode } from './lib/build-console.mjs'
import { SERVICE_ENVIRONMENTS } from '../src/config/service-environments.ts'
import {
  resolveBuildChannel,
  resolveBuildNetwork,
  resolveE2eProfile,
  resolveServiceEnvironment
} from './lib/extension-build-config.ts'

import {
  inspectWasmBindgenPackage,
  verifyWasmPackageIntegrity
} from '../../../scripts/lib/wasm-package-integrity.mjs'

const isPlaywrightBuild = process.env.PLAYWRIGHT_E2E === '1'
const networkMode = resolveBuildNetwork(process.env.NETWORK_MODE)
const buildChannel = resolveBuildChannel(process.env.BUILD_CHANNEL)
const isProductionChannel = buildChannel === 'production'
const isReleaseChannel = buildChannel !== 'development'
const service = isReleaseChannel
  ? resolveServiceEnvironment(process.env.SERVICE_ENV, buildChannel)
  : null
const otherServices = service
  ? Object.values(SERVICE_ENVIRONMENTS[service === 'production' ? 'staging' : 'production'])
  : []
const expectedOutputDirectoryName = isPlaywrightBuild
  ? path.posix.join('e2e-dist', resolveE2eProfile(networkMode, process.env.E2E_BUILD_PROFILE))
  : networkMode === 'testnet'
    ? path.posix.join('e2e-dist', 'testnet-build-check')
    : 'dist'
const outputDirectoryName = process.argv[2] ?? expectedOutputDirectoryName
if (outputDirectoryName !== expectedOutputDirectoryName) {
  throw new Error(`Invalid build-surface output directory: ${outputDirectoryName}`)
}
const outputDirectory = path.resolve(outputDirectoryName)
const textExtensions = new Set(['.html', '.js', '.json'])
const conformanceMarker = '.conformance-'
const testHarnessFiles = [
  'tests/extension/credential-repository-integration.html',
  'tests/extension/transaction-repository-integration.html',
  'tests/extension/bitcoin-discovery-repository-integration.html'
]
const extensionDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function verifyBundledLedgerLicenses() {
  for (const notice of collectLedgerDependencyNotices(extensionDirectory)) {
    const bundled = await readFile(path.join(outputDirectory, notice.fileName))
    if (!bundled.equals(notice.source)) {
      throw new Error(
        `Bundled dependency notice differs from the installed package: ${notice.fileName}`
      )
    }
  }
}

async function verifyPackagedWasm({ directory, moduleName, engine, schemaVersion, sourceCommit }) {
  const manifest = JSON.parse(await readFile(path.join(directory, 'wasm-integrity.json'), 'utf8'))
  const [verifiedManifest, inspection] = await Promise.all([
    verifyWasmPackageIntegrity(directory, manifest),
    inspectWasmBindgenPackage(directory, moduleName)
  ])
  if (
    verifiedManifest.engine !== engine ||
    verifiedManifest.schemaVersion !== schemaVersion ||
    verifiedManifest.sourceCommit !== sourceCommit ||
    verifiedManifest.packageVersion !== inspection.packageVersion ||
    !inspection.binaryHasWasmMagic ||
    !inspection.loaderReferencesBinary ||
    inspection.missingTypeExports.length > 0 ||
    inspection.missingSupportImports.length > 0
  ) {
    throw new Error(`${engine} WASM package failed structural or provenance verification`)
  }
}

await Promise.all([
  verifyBundledLedgerLicenses(),
  verifyPackagedWasm({
    directory: path.join(extensionDirectory, 'src/lib/wasm-pkg'),
    moduleName: 'zcash_wallet_wasm',
    engine: 'zcash',
    schemaVersion: 3,
    sourceCommit: 'a9460e618a449ac68ec3a8d8da1a900c7bd2c79f'
  }),
  verifyPackagedWasm({
    directory: path.join(extensionDirectory, 'src/infrastructure/generated/wasm/multichain'),
    moduleName: 'wallet_wasm',
    engine: 'multichain',
    schemaVersion: 2,
    sourceCommit: '6fd4a4e95decbe58d9bfe40d122ff052ce00c7a3'
  })
])

async function collectFiles(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const relativePath = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path.join(directory, entry.name), relativePath)))
    } else {
      files.push(relativePath)
    }
  }
  return files
}

const files = await collectFiles(outputDirectory)
const fileSet = new Set(files)
let containsConformanceRoute = false
const productionDiagnosticFiles = []

for (const relativePath of files) {
  if (!textExtensions.has(path.extname(relativePath))) continue
  const content = await readFile(path.join(outputDirectory, relativePath), 'utf8')
  if (otherServices.some(value => content.includes(value))) {
    throw new Error(`Unexpected service configuration in ${relativePath} for ${service}`)
  }
  if (content.includes(conformanceMarker)) containsConformanceRoute = true
  if (
    isProductionChannel &&
    path.extname(relativePath) === '.js' &&
    hasStrippedConsoleCode(content, relativePath)
  ) {
    productionDiagnosticFiles.push(relativePath)
  }
}

if (isPlaywrightBuild) {
  if (
    !containsConformanceRoute ||
    !fileSet.has('e2e-build-profile.json') ||
    testHarnessFiles.some(file => !fileSet.has(file))
  ) {
    throw new Error('E2E build is missing its Multichain conformance surface')
  }
} else if (
  containsConformanceRoute ||
  fileSet.has('e2e-build-profile.json') ||
  testHarnessFiles.some(file => fileSet.has(file))
) {
  throw new Error('Production build contains an E2E-only surface')
}
if (productionDiagnosticFiles.length > 0) {
  throw new Error(
    `Production build contains diagnostic code: ${productionDiagnosticFiles.join(', ')}`
  )
}
if (isReleaseChannel) {
  const manifest = JSON.parse(await readFile(path.join(outputDirectory, 'manifest.json'), 'utf8'))
  if (String(manifest.name).includes('[Staging]') !== (service === 'staging')) {
    throw new Error('Extension name does not match the selected service environment')
  }
  const iconPaths = [
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {})
  ]
  if (
    String(manifest.name).startsWith('[Dev]') ||
    String(manifest.version_name ?? '').includes('-dev.') ||
    iconPaths.some(icon => String(icon).startsWith('icons/dev/'))
  ) {
    throw new Error('Release build carries the test-build icon, name or version')
  }
}

console.log(
  [
    isPlaywrightBuild
      ? 'Verified E2E-only Multichain conformance surface'
      : 'Verified production build excludes E2E-only surfaces',
    'Verified packaged Zcash and Multichain WASM integrity',
    ...(isProductionChannel
      ? ['Verified production build excludes console.debug/info/warn/log and debugger statements']
      : []),
    ...(isReleaseChannel ? [`Verified ${service} service isolation and extension identity`] : [])
  ].join('\n')
)
