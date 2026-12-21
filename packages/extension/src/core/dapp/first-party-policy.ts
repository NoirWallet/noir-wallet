import { isBetaBuild, isDevelopmentBuild } from '@/config/build-channel'

const AUTO_CONNECT_DAPP_ORIGINS: ReadonlySet<string> = new Set([
  'https://app.zknoir.com',
  'https://noirdevelop.refburrow.top'
])

// The hosted workbench, where the wallet opens a task's page by default.
const HOSTED_WORKBENCH_ORIGIN = 'https://noir-workbench.pages.dev'

// Task PEA workbench methods create addresses and sign without per-transaction prompts inside a
// task authorization, so they stay limited to the official workbench origins and the Dashboard.
// The Dashboard is served only from www: the bare zknoir.com redirects there.
const WORKBENCH_DAPP_ORIGINS: ReadonlySet<string> = new Set([
  'https://app.zknoir.com',
  'https://www.zknoir.com',
  'https://noirdevelop.refburrow.top',
  HOSTED_WORKBENCH_ORIGIN
])

// Development builds, test packages included, also serve the workbench from a local dev server.
const DEVELOPMENT_WORKBENCH_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):[0-9]{2,5}$/
// Development and Beta builds also serve the Dashboard's preview deployments while the two are
// integrated, so its testers can use this repository's PR builds: its Pages project and the
// per-branch and per-commit subdomains only that project creates. Production builds never do.
const DASHBOARD_PREVIEW_ORIGIN = /^https:\/\/(?:[a-z0-9-]{1,63}\.)?noir-meme-preview\.pages\.dev$/

export function isDevelopmentWorkbenchOrigin(
  origin: string,
  development: boolean = isDevelopmentBuild()
): boolean {
  return development && DEVELOPMENT_WORKBENCH_ORIGIN.test(origin)
}

export function isDashboardPreviewOrigin(
  origin: string,
  prerelease: boolean = isDevelopmentBuild() || isBetaBuild()
): boolean {
  return prerelease && DASHBOARD_PREVIEW_ORIGIN.test(origin)
}

export function isWorkbenchOrigin(origin: string): boolean {
  return (
    WORKBENCH_DAPP_ORIGINS.has(origin) ||
    isDevelopmentWorkbenchOrigin(origin) ||
    isDashboardPreviewOrigin(origin)
  )
}

/**
 * Where the wallet opens the workbench for a task: the site that trades with it, else the hosted
 * workbench.
 */
export function workbenchOriginFor(
  origin: string | null,
  development: boolean = isDevelopmentBuild(),
  beta: boolean = isBetaBuild()
): string {
  if (
    origin !== null &&
    (WORKBENCH_DAPP_ORIGINS.has(origin) ||
      isDevelopmentWorkbenchOrigin(origin, development) ||
      isDashboardPreviewOrigin(origin, development || beta))
  ) {
    return origin
  }
  return HOSTED_WORKBENCH_ORIGIN
}

export function shouldAutoConnectDApp(origin: string): boolean {
  return AUTO_CONNECT_DAPP_ORIGINS.has(origin)
}

export function getDAppSessionScopeLimit(origin?: string): number {
  // Official apps include the bundled catalog and up to 32 custom EVM networks.
  return origin !== undefined && shouldAutoConnectDApp(origin) ? 64 : 16
}
