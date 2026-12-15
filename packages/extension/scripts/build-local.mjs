// Builds the whole wallet into dist-dev, the folder Chrome loads for local development, with the
// dev server's extension key. Unlike the dev server's shell, this build does not need a running
// dev server, and Chrome keeps the same extension ID and wallet data.
//
// The workbench needs Solana operations, so every chain is on unless ENABLED_CHAIN_FEATURE_FLAGS
// says otherwise. Refresh the extension in chrome://extensions afterwards; never remove it, which
// deletes its wallet data.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = {
  ...process.env,
  LOCAL_INSTALL: '1',
  BUILD_CHANNEL: 'development',
  ENABLED_CHAIN_FEATURE_FLAGS:
    process.env.ENABLED_CHAIN_FEATURE_FLAGS ?? 'chain.evm,chain.bitcoin,chain.solana,chain.near'
}
delete env.EXTENSION_DEV_SERVER
delete env.PLAYWRIGHT_E2E

for (const args of [
  ['run', 'type-check'],
  ['exec', 'vite', 'build', '--config', 'vite.config.ts']
]) {
  const result = spawnSync('pnpm', args, { cwd: root, env, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
console.log(
  `\nBuilt into ${path.join(root, 'dist-dev')} (chains: ${env.ENABLED_CHAIN_FEATURE_FLAGS}).` +
    '\nRefresh "[Dev] Noir Wallet" in chrome://extensions. Do not remove it: that deletes its wallet data.'
)
