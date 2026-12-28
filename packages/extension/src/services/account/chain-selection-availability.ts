import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  type AdapterFamily,
  isChainFamilyEnabled as isSelectableChainFamily,
  type ChainFeatureFlagValue
} from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs } from '@/config/networks'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'

export { isSelectableChainFamily }

export const DEFERRED_CHAIN_CHOICES = Object.freeze(
  ADAPTER_FAMILIES.filter(family => CHAIN_FAMILY_POLICY[family].deferred).map(family => ({
    family,
    label: CHAIN_FAMILY_POLICY[family].label,
    iconAlias: family
  }))
)

const swapAliases: ReadonlyMap<string, AdapterFamily> = new Map([
  ['zec', 'zcash'],
  ['zcash', 'zcash'],
  ['btc', 'bitcoin'],
  ['bitcoin', 'bitcoin'],
  ['sol', 'solana'],
  ['solana', 'solana'],
  ['near', 'near']
])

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
  const family = swapAliases.get(normalized)
  if (family) return isSelectableChainFamily(family, enabledFlags)
  return (
    isSelectableChainFamily('evm', enabledFlags) &&
    (RHEA_SWAP_CHAIN_CATALOG.some(
      chain => chain.walletFamily === 'evm' && chain.blockchain === normalized
    ) ||
      resolveIntentsEvmChainId(normalized, getEvmNetworkConfigs('mainnet')) !== null)
  )
}
