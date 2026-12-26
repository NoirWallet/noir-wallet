import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'

/**
 * Task addresses, task authorizations and the workbench's wallet methods. Task trades run on BSC,
 * so they follow EVM operations, which release builds include.
 */
export const taskFeaturesEnabled = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
).newOperationsEnabled
