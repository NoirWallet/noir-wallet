import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import { getEvmNetworkConfigs, getNearNetworkConfig } from '@/config/networks'
import type { PortfolioReadModel } from '@/core/portfolio'
import { getZcashChainId } from '@/core/chains/registry'
import {
  supportsEvmPrivateExecution,
  supportsLedgerNativeZecConfidentialSwap
} from '@/core/chains/evm/execution-capability'
import {
  isNewWalletFamilyEnabled,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { FundingSource, KeySource, Network } from '@/types'
import type { IntentsManagedAsset } from '@/services/clients/near-intents/types/managed-asset'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { getAssetDomainRaw } from '@/popup/services/asset-domains'
import type { ShieldFundingAsset } from './transfer'
import {
  getZcashTokenPickerChain,
  listShieldFundingAssets,
  shieldFundingAvailableRaw,
  shieldFundingSources
} from './transfer'
import {
  parseShieldSwapZecSourceParam,
  shieldSwapZecSourceParam,
  type ShieldSwapZecSourceKind
} from './swap-zec-source-param'

export { parseShieldSwapZecSourceParam, shieldSwapZecSourceParam, type ShieldSwapZecSourceKind }

export const SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID = 'shield-swap-source:zec:intents' as const
export const SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID = 'shield-swap-source:zec:native-shielded' as const
export const SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID =
  'shield-swap-source:zec:transparent' as const

export function isShieldSwapZecSelectionId(id: string | null | undefined): boolean {
  return (
    id === SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID ||
    id === SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID ||
    id === SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
  )
}

export interface ShieldSwapZecSourceOption {
  readonly selectionId: string
  readonly kind: ShieldSwapZecSourceKind
  readonly symbol: string
  readonly iconUrl?: string
  readonly badgeBlockchain: string
  readonly chainId: string
  readonly chainName: string
  readonly sourceLabel?: string
  readonly availableRaw: string
  readonly decimals: number
  readonly intentsWalletAssetId?: string
  readonly disabledReason?: string
}

function isZecSymbol(symbol: string): boolean {
  return symbol.trim().toUpperCase() === 'ZEC'
}

function findIntentsZecFundingAsset(
  sources: readonly ShieldFundingAsset[]
): ShieldFundingAsset | null {
  return sources.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET) ?? null
}

function zcashShieldNativeAsset(model: PortfolioReadModel | null, network: Network) {
  const zcashChainId = getZcashChainId(network)
  return (
    model?.assets.find(
      asset =>
        asset.asset.chainId === zcashChainId &&
        asset.asset.kind === 'native' &&
        isZecSymbol(asset.metadata.symbol)
    ) ?? null
  )
}

export function resolveShieldNativeZecSwapAvailable(input: {
  readonly network: Network
  readonly portfolio: PortfolioReadModel | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly zcashAccountEnabled: boolean
}): boolean {
  const zcashReleased = isNewWalletFamilyEnabled('zcash', input.enabledFlags)
  const registry = createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(input.network)
  )
  const zcashInProduct = registry.list().some(chain => chain.family === 'zcash')
  return zcashReleased && zcashInProduct && input.zcashAccountEnabled
}

export function hasNativeZecConfidentialSwapRoute(
  account: AccountNetworksView | null,
  network: Network,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  const settlementChainId = getEvmNetworkConfigs(network)[0]?.chainId
  if (!account) return false
  const evmEnabled = resolveEvmFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  if (supportsEvmPrivateExecution(account.walletSource)) {
    return evmEnabled && account.networks.some(entry => entry.chain.id === settlementChainId)
  }
  if (
    network !== 'mainnet' ||
    !supportsLedgerNativeZecConfidentialSwap(account.walletSource) ||
    !account.networks.some(entry => entry.chain.id === getZcashChainId(network))
  )
    return false
  const nearEnabled = resolveNearFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  const nearChainId = getNearNetworkConfig(network).chainId
  return account.networks.some(
    ({ chain }) =>
      (evmEnabled && chain.family === 'evm') || (nearEnabled && chain.id === nearChainId)
  )
}

export function canFundNativeZecConfidential(input: {
  readonly account: AccountNetworksView | null
  readonly network: Network
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly keySource: KeySource | undefined
  readonly fundingSource: FundingSource
}): boolean {
  const { account, network, enabledFlags, keySource, fundingSource } = input
  return (
    network === 'mainnet' &&
    !getFundingSourceUnavailableReason(keySource, fundingSource) &&
    hasNativeZecConfidentialSwapRoute(account, network, enabledFlags) &&
    resolveShieldNativeZecSwapAvailable({
      network,
      portfolio: null,
      enabledFlags,
      zcashAccountEnabled: account?.networks.some(entry => entry.chain.family === 'zcash') ?? false
    })
  )
}

export function canSwapNativeShieldZec(
  input: Omit<Parameters<typeof canFundNativeZecConfidential>[0], 'fundingSource'>
): boolean {
  return canFundNativeZecConfidential({ ...input, fundingSource: 'shielded' })
}

export function buildShieldSwapZecSourceOptions(input: {
  readonly network: Network
  readonly sources: readonly ShieldFundingAsset[]
  readonly balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
  readonly portfolio: PortfolioReadModel | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly zcashAccountEnabled: boolean
  readonly keySource: KeySource | undefined
}): readonly ShieldSwapZecSourceOption[] {
  const intentsAsset = findIntentsZecFundingAsset(input.sources)
  const options: ShieldSwapZecSourceOption[] = []
  const zcashChain = getZcashTokenPickerChain(input.network)

  if (intentsAsset) {
    const availableRaw = shieldFundingAvailableRaw(intentsAsset, input.balances)
    options.push(
      Object.freeze({
        selectionId: SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID,
        kind: 'intents',
        symbol: intentsAsset.asset.metadata.symbol,
        iconUrl: intentsAsset.asset.metadata.iconUrl,
        ...zcashChain,
        sourceLabel: 'NEAR Confidential',
        availableRaw,
        decimals: intentsAsset.asset.metadata.decimals,
        intentsWalletAssetId: intentsAsset.asset.asset.id
      })
    )
  }

  if (
    resolveShieldNativeZecSwapAvailable({
      network: input.network,
      portfolio: input.portfolio,
      enabledFlags: input.enabledFlags,
      zcashAccountEnabled: input.zcashAccountEnabled
    })
  ) {
    const nativeAsset = zcashShieldNativeAsset(input.portfolio, input.network)
    const shieldedRaw = nativeAsset ? getAssetDomainRaw(nativeAsset, 'shield') : null
    try {
      const availableRaw = (
        BigInt(shieldedRaw ?? '0') - BigInt(nativeAsset?.balance.shieldedPendingRaw ?? '0')
      ).toString()
      if (nativeAsset && shieldedRaw !== null && BigInt(availableRaw) >= 0n) {
        options.push(
          Object.freeze({
            selectionId: SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID,
            kind: 'native-shielded',
            symbol: nativeAsset.metadata.symbol,
            iconUrl: nativeAsset.metadata.iconUrl,
            ...zcashChain,
            availableRaw,
            decimals: nativeAsset.metadata.decimals
          })
        )
      }
    } catch {
      // Omit native ZEC when shielded balance is unavailable.
    }
  }

  return Object.freeze(options)
}

export const EMPTY_SHIELD_SWAP_FUNDING_CATALOG = Object.freeze({
  fundingOptions: Object.freeze([]) as readonly ShieldFundingAsset[],
  sourceChoices: Object.freeze([]) as readonly ShieldFundingAsset[],
  zecSourceOptions: Object.freeze([]) as readonly ShieldSwapZecSourceOption[]
})

export function buildShieldSwapFundingCatalog(input: {
  readonly portfolio: PortfolioReadModel | null
  readonly managedAssets: readonly IntentsManagedAsset[]
  readonly tokens: readonly NearIntentsToken[]
  readonly network: Network
  readonly balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly zcashAccountEnabled: boolean
  readonly keySource: KeySource | undefined
}): {
  readonly fundingOptions: readonly ShieldFundingAsset[]
  readonly sourceChoices: readonly ShieldFundingAsset[]
  readonly zecSourceOptions: readonly ShieldSwapZecSourceOption[]
} {
  const fundingOptions = listShieldFundingAssets(
    input.portfolio,
    input.managedAssets,
    input.tokens,
    input.network
  )
  const funded = shieldFundingSources(fundingOptions, input.balances)
  const fundedIds = new Set(funded.map(asset => asset.asset.asset.id))
  const sourceChoices = [
    ...funded,
    ...fundingOptions.filter(asset => !fundedIds.has(asset.asset.asset.id))
  ]
  return {
    fundingOptions,
    sourceChoices,
    zecSourceOptions: buildShieldSwapZecSourceOptions({
      network: input.network,
      sources: sourceChoices,
      balances: input.balances,
      portfolio: input.portfolio,
      enabledFlags: input.enabledFlags,
      zcashAccountEnabled: input.zcashAccountEnabled,
      keySource: input.keySource
    })
  }
}

export function resolveShieldConfidentialFromAssetId(
  fromId: string | null,
  zecOptions: readonly ShieldSwapZecSourceOption[]
): string | null {
  if (!fromId || isShieldSwapZecSelectionId(fromId)) {
    const intents = zecOptions.find(option => option.kind === 'intents')
    return intents?.intentsWalletAssetId ?? null
  }
  return fromId
}
