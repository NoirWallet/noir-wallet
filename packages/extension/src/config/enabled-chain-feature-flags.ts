import { isChainFeatureFlag, type ChainFeatureFlagValue } from './multichain-feature-flags'

// Vite replaces the compile-time flag list. Node tests leave the identifier
// unbound, so a missing list stays empty instead of changing the defaults.
export function readEnabledChainFeatureFlags(): readonly ChainFeatureFlagValue[] {
  if (
    typeof __ENABLED_CHAIN_FEATURE_FLAGS__ === 'undefined' ||
    !Array.isArray(__ENABLED_CHAIN_FEATURE_FLAGS__)
  )
    return []
  return Object.freeze(
    __ENABLED_CHAIN_FEATURE_FLAGS__.filter(
      (flag): flag is ChainFeatureFlagValue => typeof flag === 'string' && isChainFeatureFlag(flag)
    )
  )
}
