import type { ServiceEnvironment } from '../../src/config/service-environments'

export type BuildChannel = 'development' | 'beta' | 'production'

export function resolveBuildNetwork(configured: string | undefined) {
  const network = configured ?? 'mainnet'
  if (network === 'mainnet' || network === 'testnet') return network
  throw new Error(`Unsupported NETWORK_MODE: ${network}`)
}

export function resolveE2eProfile(network: 'mainnet' | 'testnet', configured?: string): string {
  const profile = configured ?? `${network}-default`
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(profile)) {
    throw new Error(`Invalid E2E_BUILD_PROFILE: ${profile}`)
  }
  if (!profile.startsWith(`${network}-`)) {
    throw new Error(`E2E_BUILD_PROFILE ${profile} does not match NETWORK_MODE ${network}`)
  }
  return profile
}

export function resolveBuildChannel(configured: string | undefined): BuildChannel {
  const channel = configured ?? 'development'
  if (channel === 'development' || channel === 'beta' || channel === 'production') return channel
  throw new Error('BUILD_CHANNEL must be development, beta, or production')
}

export function resolveServiceEnvironment(
  configured: string | undefined,
  channel: BuildChannel
): ServiceEnvironment {
  const environment = configured ?? 'production'
  if (environment !== 'production' && environment !== 'staging') {
    throw new Error('SERVICE_ENV must be production or staging')
  }
  if (environment === 'staging' && channel === 'production') {
    throw new Error('BUILD_CHANNEL=production requires SERVICE_ENV=production')
  }
  return environment
}

export const DEVELOPMENT_EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAyni58fylwqC4hhsbQ/dB2ZLhFc4823YaBd/uy2wQsqSwLa8ED5ST8o+wHEu+L4fzgyNSDB1+wYfuhvWgqFpyVBvZQuxUSqHS9I89/ElPu4MY7rZMTGfRriVkglpgK9cYo8uto81+t/0RWzpUQb9dw/44PtA0xwAkOZIy0fF+CpU0gGxuL5sp7KTWEuTR5gri6ZMXy+q9HY5Yma81G50xeRPcF8KryZdrlbdkkWJLY25KgniC1wE+ULWNHzRMgBJsMKymbctbWBxXp1K25N0cQRYFzaRCPJw5LBycNtbrlNykDzHs4yZoqA5J4hSiN13rJw8+AxktRqQ8GZKjg9lCXwIDAQAB'

export function resolveDevelopmentExtensionKey(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  const devServer = env.EXTENSION_DEV_SERVER === '1'
  const localInstall = isLocalInstallBuild(env)
  const testPackage = env.TEST_PACKAGE === '1'
  if (!devServer && !localInstall && !testPackage) return undefined
  if (env.BUILD_CHANNEL !== undefined && env.BUILD_CHANNEL !== 'development') {
    throw new Error(
      `${devServer ? 'EXTENSION_DEV_SERVER' : localInstall ? 'LOCAL_INSTALL' : 'TEST_PACKAGE'} requires BUILD_CHANNEL=development`
    )
  }
  return DEVELOPMENT_EXTENSION_PUBLIC_KEY
}

/**
 * A local install build (`pnpm build:local`) is a complete development build written to
 * `dist-dev` with the dev server's extension key. Chrome then keeps the same extension ID, and the
 * same wallet data, whether `dist-dev` holds a dev-server shell or this build, and the wallet no
 * longer breaks when the dev server stops.
 */
export function isLocalInstallBuild(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.LOCAL_INSTALL === '1' && env.EXTENSION_DEV_SERVER !== '1' && env.PLAYWRIGHT_E2E !== '1'
}

/**
 * Every build that is not a Beta or production release, apart from isolated browser-verification
 * builds, carries the test-build marks: a DEV band on its icon and a dated version label. A test
 * build shared with testers then cannot be mistaken for the store version installed next to it.
 */
export function isMarkedTestBuild(env: Readonly<Record<string, string | undefined>>): boolean {
  return resolveBuildChannel(env.BUILD_CHANNEL) === 'development' && env.PLAYWRIGHT_E2E !== '1'
}

/**
 * The version a test build shows in chrome://extensions, such as "2.1.4-dev.20261208.1950
 * (904f290a)": when it was built, in the builder's local time, and from which commit.
 */
export function testBuildVersionName(version: string, builtAt: Date, commit?: string): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = `${builtAt.getFullYear()}${pad(builtAt.getMonth() + 1)}${pad(builtAt.getDate())}`
  const time = `${pad(builtAt.getHours())}${pad(builtAt.getMinutes())}`
  return `${version}-dev.${date}.${time}${commit ? ` (${commit})` : ''}`
}

export function resolvePrOrigins(env: Readonly<Record<string, string | undefined>>) {
  if (
    env.GITHUB_EVENT_NAME !== 'pull_request' ||
    (env.BUILD_CHANNEL !== 'development' && env.BUILD_CHANNEL !== 'beta')
  ) {
    return { app: null, workbench: null }
  }

  function origin(value?: string): string | null {
    if (!value) return null
    if (!value.startsWith('https://') || new URL(value).origin !== value) {
      throw new Error('PR preview origins must be exact HTTPS origins')
    }
    return value
  }

  return { app: origin(env.PR_APP_ORIGIN), workbench: origin(env.PR_WORKBENCH_ORIGIN) }
}

export const DEFAULT_HISTORY_API_ORIGIN = 'https://history-proxy.zknoir.com'

export function resolveHistoryApiOrigin(
  configuredOrigin: string | undefined,
  buildChannel: BuildChannel
): string {
  const configured = configuredOrigin?.trim() || DEFAULT_HISTORY_API_ORIGIN
  let url: URL
  try {
    url = new URL(configured)
  } catch {
    throw new Error('EVM_HISTORY_API_ORIGIN must be an absolute URL')
  }
  const loopbackDevelopmentEndpoint =
    buildChannel === 'development' &&
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  if (
    (url.protocol !== 'https:' && !loopbackDevelopmentEndpoint) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    (url.pathname !== '/' && url.pathname !== '')
  ) {
    throw new Error(
      'EVM_HISTORY_API_ORIGIN must be a credential-free HTTPS origin (loopback HTTP is development-only)'
    )
  }
  return url.origin
}

// BSC nodes task addresses trade through, first preferred: both serve eth_simulateV1, which the
// wallet plans every BSC trade with, and BNB Chain's own answered fastest when measured.
export const DEFAULT_BSC_TASK_RPC_URLS: readonly string[] = Object.freeze([
  'https://bsc-dataseed.bnbchain.org',
  'https://bsc-rpc.publicnode.com'
])

/**
 * The BSC nodes for task trades, from a comma-separated list of https URLs, first preferred. A paid
 * node's URL may carry its key in the path, so the list is never logged.
 */
export function resolveBscTaskRpcUrls(configured: string | undefined): readonly string[] {
  const urls = (configured ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)
  if (urls.length === 0) return DEFAULT_BSC_TASK_RPC_URLS
  if (urls.length > 4) throw new Error('BSC_TASK_RPC_URLS lists at most 4 nodes')
  for (const configuredUrl of urls) {
    let url: URL
    try {
      url = new URL(configuredUrl)
    } catch {
      throw new Error('BSC_TASK_RPC_URLS must list absolute URLs')
    }
    if (url.protocol !== 'https:' || url.username.length > 0 || url.password.length > 0) {
      throw new Error('BSC_TASK_RPC_URLS must list https URLs without credentials')
    }
  }
  return Object.freeze(urls)
}
