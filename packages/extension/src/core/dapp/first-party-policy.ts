import { isDevelopmentBuild } from '@/config/build-channel'

const APP_ORIGIN = 'https://app.zknoir.com'

// Development builds, test packages included, also serve the workbench from a local dev server.
const DEVELOPMENT_WORKBENCH_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):[0-9]{2,5}$/

export function isDevelopmentWorkbenchOrigin(origin: string): boolean {
  return isDevelopmentBuild() && DEVELOPMENT_WORKBENCH_ORIGIN.test(origin)
}

export function shouldAutoConnectDApp(origin: string): boolean {
  return (
    origin === APP_ORIGIN || (typeof __PR_APP_ORIGIN__ === 'string' && origin === __PR_APP_ORIGIN__)
  )
}

function previewWorkbench(): string | null {
  return typeof __PR_WORKBENCH_ORIGIN__ === 'string' ? __PR_WORKBENCH_ORIGIN__ : null
}

export function isWorkbenchOrigin(origin: string): boolean {
  return (
    shouldAutoConnectDApp(origin) ||
    origin === previewWorkbench() ||
    isDevelopmentWorkbenchOrigin(origin)
  )
}

export function workbenchOriginFor(origin: string | null): string | null {
  return origin && isWorkbenchOrigin(origin) ? origin : previewWorkbench()
}

export function getDAppSessionScopeLimit(origin?: string): number {
  // Official apps include the bundled catalog and up to 32 custom EVM networks.
  return origin !== undefined && shouldAutoConnectDApp(origin) ? 64 : 16
}
