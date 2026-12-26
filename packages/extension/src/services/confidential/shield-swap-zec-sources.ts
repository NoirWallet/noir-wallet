import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { getEvmNetworkConfigs } from '@/config/networks'
import type { PortfolioReadModel } from '@/core/portfolio'
import { getZcashChainId } from '@/core/chains/registry'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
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
import {
  getFundingSourceUnavailableReason,
  type FundingSourceOption
} from '@/core/wallet/funding-source'
import type { FundingSource, KeySource, Network, ZcashBalance } from '@/types'
import { ZEC_DECIMALS } from '@/config/wallet'
import { formatSortAddress } from '@/lib/format'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { bonsaiFundingLabels } from '@/services/account/account-network-presentation'
import { getZcashFundingReceivers } from '@/services/send/zcash-send-validation'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { accountShieldLoginKind, canAuthorizeNearConfidentialShield } from './shield-login'
import type { ShieldFundingAsset } from './shield-transfer'
import { getZcashTokenPickerChain, shieldFundingAvailableRaw } from './shield-transfer'
import { isSameSwapAsset } from '@/services/swap/swap-token-selection'

export type ShieldSwapZecSourceKind = 'intents' | `native-${FundingSource}`
export type NativeZecSwapRow = ReturnType<typeof buildZcashSwapRows>['sources'][number]

export function buildZcashSwapRows(
  options: readonly FundingSourceOption[],
  balance: ZcashBalance | null,
  network: Network,
  priceUsd?: string | number | null
) {
  const chain = getZcashTokenPickerChain(network)
  const row = (option: FundingSourceOption, multiple = false) => ({
    ...chain,
    key: `${option.type}:${option.address}`,
    assetId: ZEC_ZCASH_ASSET,
    symbol: 'ZEC',
    nativeIconChain: 'zcash',
    zcashFundingSource: option.type,
    searchTerms: ['ZEC', 'Zcash', option.type, bonsaiFundingLabels[option.type], option.address],
    subtitle: multiple ? formatSortAddress(option.address) : chain.chainName,
    title: multiple ? option.address : undefined,
    availableRaw: parseDisplayUnitAmount(option.available, ZEC_DECIMALS),
    decimals: ZEC_DECIMALS,
    priceUsd,
    option
  })
  const destinations = options.filter(option => option.address).map(option => row(option))
  const sources = options.flatMap(option => {
    const receivers = getZcashFundingReceivers(option, balance)
    return receivers.map(receiver => ({
      ...row(receiver, receivers.length > 1),
      quoteSourceAddress: receiver.type === 'bonsai' ? receiver.address : undefined,
      refundAddress:
        receiver.type === 'shielded'
          ? options.find(item => item.type === 'transparent')?.address
          : receiver.address
    }))
  })
  return { sources, destinations }
}

export function parseShieldSwapZecSourceParam(
  value: string | null | undefined
): FundingSource | 'intents' | null {
  if (value === 'intents') return 'intents'
  if (value === 'native' || value === 'native-shielded') return 'shielded'
  if (value === 'native-transparent') return 'transparent'
  if (value === 'native-bonsai') return 'bonsai'
  return null
}

export function shieldSwapZecSourceParam(kind: ShieldSwapZecSourceKind): string {
  return kind === 'native-shielded' ? 'native' : kind
}

export function resolveDefaultShieldZecSource(input: {
  readonly nativeZecShieldAvailable: boolean
  readonly nativeZecConfidentialAvailable: boolean
  readonly confidentialShieldAvailable: boolean
  readonly savedTokenInId?: string | null
}): ShieldSwapZecSourceKind {
  return input.nativeZecShieldAvailable &&
    input.nativeZecConfidentialAvailable &&
    (!input.confidentialShieldAvailable || isSameSwapAsset(ZEC_ZCASH_ASSET, input.savedTokenInId))
    ? 'native-shielded'
    : 'intents'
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
  if (!account) return false
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(account.walletSource)
  if (
    !zcash.supported ||
    !account.networks.some(entry => entry.chain.id === getZcashChainId(network))
  )
    return false
  const evmEnabled = resolveEvmFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  if (!interactionRequired) {
    const settlementChainId = getEvmNetworkConfigs(network)[0]?.chainId
    return evmEnabled && account.networks.some(entry => entry.chain.id === settlementChainId)
  }
  if (
    !zcash.restrictedDestinations ||
    !canAuthorizeNearConfidentialShield(account, network === 'mainnet')
  )
    return false
  return accountShieldLoginKind(account) === 'evm'
    ? evmEnabled
    : resolveNearFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
}

export function canFundNativeZecConfidential(input: {
  readonly account: AccountNetworksView | null
  readonly network: Network
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly keySource: KeySource | undefined
  readonly fundingSource: FundingSource
}): boolean {
  const { account, network, enabledFlags, keySource, fundingSource } = input
  const { zcash } = getAccountExecutionCapabilities(account?.walletSource, keySource)
  return (
    zcash.supported &&
    (fundingSource !== 'bonsai' || zcash.bonsai) &&
    !getFundingSourceUnavailableReason(zcash.keySource, fundingSource) &&
    (network === 'testnet' || hasNativeZecConfidentialSwapRoute(account, network, enabledFlags)) &&
    resolveShieldNativeZecSwapAvailable({
      network,
      portfolio: null,
      enabledFlags,
      zcashAccountEnabled:
        account?.networks.some(entry => entry.chain.id === getZcashChainId(network)) ?? false
    })
  )
}

export function canSwapNativeShieldZec(
  input: Omit<Parameters<typeof canFundNativeZecConfidential>[0], 'fundingSource'>
): boolean {
  return canFundNativeZecConfidential({ ...input, fundingSource: 'shielded' })
}

export function buildShieldSwapZecSourceOption(input: {
  readonly network: Network
  readonly sources: readonly ShieldFundingAsset[]
  readonly balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
}) {
  const asset = input.sources.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET)
  if (!asset) return null
  return {
    key: asset.asset.asset.id,
    assetId: ZEC_ZCASH_ASSET,
    symbol: asset.asset.metadata.symbol,
    iconUrl: asset.asset.metadata.iconUrl,
    ...getZcashTokenPickerChain(input.network),
    sourceLabel: 'NEAR Confidential',
    nativeIconChain: 'zcash',
    availableRaw: shieldFundingAvailableRaw(asset, input.balances),
    decimals: asset.asset.metadata.decimals
  }
}
