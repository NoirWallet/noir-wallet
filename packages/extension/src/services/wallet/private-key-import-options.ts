import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  isChainFamilyEnabled,
  type ChainFeatureFlagValue
} from '@/config/multichain-feature-flags'

export function privateKeyImportFamilyOptions(enabledFlags: readonly ChainFeatureFlagValue[]) {
  return ADAPTER_FAMILIES.flatMap(adapter => {
    const family = CHAIN_FAMILY_POLICY[adapter].privateKey
    return family ? [{ family, enabled: isChainFamilyEnabled(adapter, enabledFlags) }] : []
  })
}
