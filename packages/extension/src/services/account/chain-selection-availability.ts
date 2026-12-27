import {
  isChainFamilyEnabled as isSelectableChainFamily,
  type ChainFeatureFlagValue
} from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs } from '@/config/networks'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'

export { isSelectableChainFamily }

export const DEFERRED_CHAIN_CHOICES = Object.freeze([
  { family: 'bitcoin', label: 'Bitcoin', iconAlias: 'bitcoin' },
  { family: 'solana', label: 'Solana', iconAlias: 'solana' },
  { family: 'near', label: 'NEAR', iconAlias: 'near' }
] as const)

export function selectableChainOptions<T extends { readonly family: string }>(
  options: readonly T[],
  enabledFlags: readonly ChainFeatureFlagValue[]
): readonly T[] {
  return options.filter(option => isSelectableChainFamily(option.family, enabledFlags))
}

export function deferredChainChoices(enabledFlags: readonly ChainFeatureFlagValue[]) {
  return DEFERRED_CHAIN_CHOICES.filter(
    option => !isSelectableChainFamily(option.family, enabledFlags)
  )
}

export function isSelectableSwapBlockchain(
  blockchain: string,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  const normalized = blockchain.trim().toLowerCase()
  if (normalized === 'zec' || normalized === 'zcash') {
    return isSelectableChainFamily('zcash', enabledFlags)
  }
  if (normalized === 'btc' || normalized === 'bitcoin') {
    return isSelectableChainFamily('bitcoin', enabledFlags)
  }
  if (normalized === 'sol' || normalized === 'solana') {
    return isSelectableChainFamily('solana', enabledFlags)
  }
  if (normalized === 'near') return isSelectableChainFamily('near', enabledFlags)
  return (
    isSelectableChainFamily('evm', enabledFlags) &&
    (RHEA_SWAP_CHAIN_CATALOG.some(
      chain => chain.walletFamily === 'evm' && chain.blockchain === normalized
    ) ||
      resolveIntentsEvmChainId(normalized, getEvmNetworkConfigs('mainnet')) !== null)
  )
}
