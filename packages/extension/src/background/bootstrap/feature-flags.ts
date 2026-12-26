import {
  isNewWalletFamilyEnabled,
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import {
  NEAR_CHAIN_FEATURE_FLAG,
  SOLANA_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'

export const evmFeatureRuntimePolicy = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
)
export const bitcoinFeatureRuntimePolicy = resolveBitcoinFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
)
export const solanaBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(SOLANA_CHAIN_FEATURE_FLAG)
export const nearBetaEnabled = __ENABLED_CHAIN_FEATURE_FLAGS__.includes(NEAR_CHAIN_FEATURE_FLAG)

export function areSolanaOperationsEnabled(): boolean {
  return resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

export function areNearOperationsEnabled(): boolean {
  return resolveNearFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
}

export type EnabledPrivateKeyChainFamily = 'eip155' | 'bip122' | 'solana' | 'near'

export function resolveEnabledPrivateKeyChainFamily(value: unknown): EnabledPrivateKeyChainFamily {
  if (
    (value === 'eip155' || value === 'bip122' || value === 'solana' || value === 'near') &&
    isNewWalletFamilyEnabled(value, __ENABLED_CHAIN_FEATURE_FLAGS__)
  )
    return value
  throw new Error('Private-key chain is not enabled in this build')
}

export function resolveEnabledPrivateKeyExportChainId(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Private-key export chain is invalid')
  if (value.startsWith('solana:')) resolveEnabledPrivateKeyChainFamily('solana')
  if (value.startsWith('near:')) resolveEnabledPrivateKeyChainFamily('near')
  return value
}
