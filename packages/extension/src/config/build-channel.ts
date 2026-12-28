/**
 * Development-channel builds include `pnpm dev`, local test packages, and browser-verification builds.
 */
export function isDevelopmentBuild(): boolean {
  return typeof __BUILD_CHANNEL__ !== 'undefined' && __BUILD_CHANNEL__ === 'development'
}
