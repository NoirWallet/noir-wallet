/**
 * Development-channel builds: `pnpm dev`, the test builds shared with testers (marked DEV and
 * "[Dev]") and browser-verification builds. Beta and production builds are not.
 */
export function isDevelopmentBuild(): boolean {
  return typeof __BUILD_CHANNEL__ !== 'undefined' && __BUILD_CHANNEL__ === 'development'
}
