import { defineManifest } from '@crxjs/vite-plugin'
import { providers } from './scripts/lib/transport-providers'
import { execFileSync } from 'node:child_process'
import packageJson from './package.json'
import { DAPP_CONTENT_SCRIPT_MATCHES, EXTENSION_SIDE_PANEL_PATH } from './src/config/extension'
import type { ServiceEnvironment } from './src/config/service-environments'
import {
  isMarkedTestBuild,
  resolveDevelopmentExtensionKey,
  testBuildVersionName
} from './scripts/lib/extension-build-config'

const { version, description } = packageJson
const transportSources = [...new Set(providers.flatMap(provider => provider.connectSrc ?? []))]

const extensionVersion = version.split('-')[0]
const developmentExtensionKey = resolveDevelopmentExtensionKey(process.env)
const markedTestBuild = isMarkedTestBuild(process.env)
const iconDir = markedTestBuild ? 'icons/dev' : 'icons'

function currentCommit(): string | undefined {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return /^[0-9a-f]{8}$/.test(commit) ? commit : undefined
  } catch {
    return undefined
  }
}

// Test builds also say when and from which commit they were built, so testers can tell builds apart.
const versionName = markedTestBuild
  ? testBuildVersionName(version, new Date(), currentCommit())
  : version !== extensionVersion
    ? version
    : undefined
const icons = {
  '16': `${iconDir}/icon16.png`,
  '32': `${iconDir}/icon32.png`,
  '48': `${iconDir}/icon48.png`,
  '128': `${iconDir}/icon128.png`
}

export const createExtensionManifest = (
  serviceEnvironment: ServiceEnvironment,
  earlyEvmProviderEnabled: boolean
) =>
  defineManifest(() => ({
    manifest_version: 3,
    ...(developmentExtensionKey ? { key: developmentExtensionKey } : {}),
    name:
      serviceEnvironment === 'staging'
        ? 'Noir Wallet: Zcash & Multichain Crypto Privacy Wallet [Staging]'
        : 'Noir Wallet: Zcash & Multichain Crypto Privacy Wallet',
    short_name: serviceEnvironment === 'staging' ? 'Noir Staging' : 'Noir Wallet',
    version: extensionVersion,
    ...(versionName ? { version_name: versionName } : {}),
    description,
    permissions: ['storage', 'offscreen', 'notifications', 'alarms', 'sidePanel', 'favicon'],
    host_permissions: ['https://*/*', 'http://localhost/*'],
    background: {
      service_worker: 'src/background/index.ts',
      type: 'module'
    },
    action: {
      default_icon: icons
    },
    side_panel: {
      default_path: EXTENSION_SIDE_PANEL_PATH
    },
    icons,
    content_scripts: [
      ...(earlyEvmProviderEnabled
        ? [
            {
              matches: [...DAPP_CONTENT_SCRIPT_MATCHES],
              all_frames: true,
              js: ['public/early-evm-provider.js'],
              run_at: 'document_start' as const,
              world: 'MAIN' as const
            }
          ]
        : []),
      {
        matches: [...DAPP_CONTENT_SCRIPT_MATCHES],
        js: ['src/content-script/index.ts'],
        all_frames: true,
        run_at: 'document_start'
      },
      {
        matches: [...DAPP_CONTENT_SCRIPT_MATCHES],
        js: ['src/content-script/inject-provider.ts'],
        all_frames: true,
        run_at: 'document_start',
        world: 'MAIN'
      }
    ],
    web_accessible_resources: [
      {
        resources: ['assets/*.js', 'assets/*.css'],
        matches: [...DAPP_CONTENT_SCRIPT_MATCHES]
      }
    ],
    content_security_policy: {
      extension_pages: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*${transportSources.map(source => ` ${source}`).join('')};`
    },
    cross_origin_embedder_policy: {
      value: 'credentialless'
    },
    cross_origin_opener_policy: {
      value: 'same-origin'
    }
  }))
