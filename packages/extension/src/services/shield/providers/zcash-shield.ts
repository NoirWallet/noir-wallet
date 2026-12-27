import { getAssetDomainRaw } from '@/services/portfolio/asset-domains'
import { getConfidentialZcashTransferRecipients } from '@/services/chains/zcash/zcash-self-transfer'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getEvmNetworkConfigs } from '@/config/networks'
import { domainBalanceFamily } from '@/core/portfolio/domain-balance-policy'
import type { ShieldProviderDefinition, ShieldVault } from '../provider-types'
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
import type { FundingSource, KeySource, Network } from '@/types'
import type { ChainDefinition, TransactionAction } from '@/core/chains/registry'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { accountShieldLoginKind, canAuthorizeNearConfidentialShield } from './near-confidential'
import {
  matchesShieldScope,
  type ShieldEligibility,
  type ShieldSwapSourceContext
} from '../provider-types'

export function canSignChainAction(chain: ChainDefinition | undefined, action: TransactionAction) {
  return (
    chain?.capabilities.signing.status === 'available' &&
    chain.capabilities.transaction.status === 'available' &&
    chain.capabilities.transaction.actions.includes(action)
  )
}

export function selectNativeZcashActions(
  chain: ChainDefinition | undefined,
  keySource?: KeySource
) {
  const canSignTransfer = canSignChainAction(chain, 'native-transfer')
  const canSpendTransparent = !getFundingSourceUnavailableReason(keySource, 'transparent')
  return {
    canSendPublic: canSignTransfer && canSpendTransparent,
    canSendShield: canSignTransfer && !getFundingSourceUnavailableReason(keySource, 'shielded'),
    canReceive: chain?.capabilities.address.status === 'available',
    canShield: canSpendTransparent && canSignChainAction(chain, 'shield')
  }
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
  enabledFlags: readonly ChainFeatureFlagValue[],
  facts?: ShieldEligibility['facts']
): boolean {
  if (!account) return false
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(account.walletSource)
  if (
    !zcash.supported ||
    !account.networks.some(
      entry => entry.chain.id === getZcashChainId(network) && entry.chain.network.kind === network
    )
  )
    return false
  const evmEnabled = resolveEvmFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  if (!interactionRequired) {
    const settlementChainId = getEvmNetworkConfigs(network)[0]?.chainId
    return (
      evmEnabled &&
      account.networks.some(
        entry => entry.chain.id === settlementChainId && entry.chain.network.kind === network
      )
    )
  }
  if (
    !zcash.restrictedDestinations ||
    !canAuthorizeNearConfidentialShield(account, network === 'mainnet', facts)
  )
    return false
  return accountShieldLoginKind(account, facts) === 'evm'
    ? evmEnabled
    : resolveNearFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
}

export function canFundNativeZecConfidential(input: {
  readonly account: AccountNetworksView | null
  readonly network: Network
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly keySource: KeySource | undefined
  readonly fundingSource: FundingSource
  readonly facts?: ShieldEligibility['facts']
}): boolean {
  const { account, network, enabledFlags, keySource, fundingSource } = input
  const { zcash } = getAccountExecutionCapabilities(account?.walletSource, keySource)
  return (
    zcash.supported &&
    (fundingSource !== 'bonsai' || zcash.bonsai) &&
    !getFundingSourceUnavailableReason(zcash.keySource, fundingSource) &&
    (network === 'testnet' ||
      hasNativeZecConfidentialSwapRoute(account, network, enabledFlags, input.facts)) &&
    resolveShieldNativeZecSwapAvailable({
      network,
      portfolio: null,
      enabledFlags,
      zcashAccountEnabled:
        account?.networks.some(
          entry =>
            entry.chain.id === getZcashChainId(network) && entry.chain.network.kind === network
        ) ?? false
    })
  )
}

export function canSwapNativeShieldZec(
  input: Omit<Parameters<typeof canFundNativeZecConfidential>[0], 'fundingSource'>
): boolean {
  return canFundNativeZecConfidential({ ...input, fundingSource: 'shielded' })
}

export function nativeShieldActions({ account, network, keySource }: ShieldEligibility) {
  const { zcash } = getAccountExecutionCapabilities(account?.walletSource, keySource)
  const chain = account?.networks.find(
    ({ chain }) =>
      chain.family === 'zcash' &&
      chain.id === getZcashChainId(network) &&
      chain.network.kind === network
  )?.chain
  return selectNativeZcashActions(zcash.supported ? chain : undefined, zcash.keySource)
}

function isEligible(request: ShieldEligibility): boolean {
  const { operation, network, assetId, enabledFlags } = request
  const nativeAssetId = `${getZcashChainId(network)}/slip44:133`
  if (assetId !== undefined && assetId !== nativeAssetId) return false
  if (request.asset && request.asset.asset.asset.id !== nativeAssetId) return false
  const actions = nativeShieldActions(request)
  switch (operation) {
    case 'receive':
      return actions.canReceive
    case 'shield':
      return actions.canShield
    case 'send':
    case 'unshield':
      return actions.canSendShield
    case 'swap':
      return (
        actions.canSendShield &&
        !!enabledFlags &&
        canSwapNativeShieldZec({ ...request, enabledFlags, keySource: request.keySource })
      )
  }
}

const zcashChainIds = new Set<string>([getZcashChainId('mainnet'), getZcashChainId('testnet')])

export const zcashShieldProvider = {
  id: 'zcash-shield',
  operations: ['send', 'receive', 'swap', 'shield', 'unshield'],
  receiveAddress({ account, network }) {
    if (!account) return null
    const chain = account.networks.find(item => item.chain.id === getZcashChainId(network))?.chain
    const address = getConfidentialZcashTransferRecipients(account, network).find(
      item => item.privacy === 'shielded'
    )?.address
    if (!chain || !address) return null
    return {
      chain,
      address,
      assetId: `${chain.id}/slip44:133`,
      tokenId: 'native-zec',
      name: 'Zcash',
      symbol: 'ZEC',
      decimals: ZEC_DECIMALS
    }
  },
  pickerOrder: 10,
  matchesChain: chain => chain.family === 'zcash',
  readBalance(asset) {
    if (domainBalanceFamily(asset) !== 'zcash') return null
    return { raw: getAssetDomainRaw(asset, 'shield'), known: true }
  },
  matchesActivity: (item, chainId, _selected, confidential) =>
    !confidential &&
    zcashChainIds.has(chainId) &&
    (item.source === 'zcash-v1' ||
      item.segments.some(
        segment => segment.target.kind === 'onchain' && zcashChainIds.has(segment.target.chainId)
      )),
  vault({ account, network, keySource, enabledFlags, zcash, groupFiat, loading, pricesLoading }) {
    const actions: Array<ShieldVault['actions'][number]> = []
    if (zcash.hasActiveZcash) {
      if (!getFundingSourceUnavailableReason(keySource, 'shielded')) actions.push('send')
      actions.push('receive')
      if (enabledFlags && canSwapNativeShieldZec({ account, network, keySource, enabledFlags }))
        actions.push('swap')
    }
    return {
      visible: zcash.showVaultCard,
      available: zcash.showVaultCard,
      needsActivation: !zcash.hasActiveZcash,
      networks:
        account?.networks
          .map(item => item.chain)
          .filter(chain => chain.id === getZcashChainId(network)) ?? [],
      fiat: groupFiat,
      loading: loading || pricesLoading,
      actions
    }
  },
  isEligible,
  fundingOptions(options: readonly FundingSourceOption[]) {
    return options.filter(option => !option.disabledReason && option.address)
  },
  selectSwapSource(
    context: ShieldSwapSourceContext,
    options: readonly FundingSourceOption[],
    fundingSource: FundingSource,
    address?: string
  ): FundingSourceOption | null {
    if (!matchesShieldScope(context) || !context.enabledFlags) return null
    if (!nativeShieldActions({ ...context, operation: 'swap' }).canSendShield) return null
    if (
      !canFundNativeZecConfidential({
        ...context,
        enabledFlags: context.enabledFlags,
        keySource: context.keySource,
        fundingSource
      })
    )
      return null
    return (
      options.find(
        option =>
          option.type === fundingSource &&
          !option.disabledReason &&
          option.address &&
          (address === undefined || option.address === address)
      ) ?? null
    )
  }
} as const satisfies ShieldProviderDefinition & Record<string, unknown>
