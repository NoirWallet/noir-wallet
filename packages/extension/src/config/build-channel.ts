/**
 * Development-channel builds: `pnpm dev`, the test builds shared with testers (marked DEV and
 * "[Dev]") and browser-verification builds. Beta and production builds are not.
 */
export function isDevelopmentBuild(): boolean {
  return typeof __BUILD_CHANNEL__ !== 'undefined' && __BUILD_CHANNEL__ === 'development'
}

/** Beta-channel builds: this repository's PR previews and the published Betas. */
export function isBetaBuild(): boolean {
  return typeof __BUILD_CHANNEL__ !== 'undefined' && __BUILD_CHANNEL__ === 'beta'
}
