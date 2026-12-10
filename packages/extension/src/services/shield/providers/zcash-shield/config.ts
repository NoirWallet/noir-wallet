import { getEvmNetworkConfigs, getNearNetworkConfig } from '@/config/networks'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import {
  supportsEvmPrivateExecution,
  supportsLedgerNativeZecConfidentialSwap
} from '@/core/chains/evm/execution-capability'
import {
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId,
  type ChainDefinition
} from '@/core/chains/registry'
import type { PortfolioAssetView } from '@/core/portfolio'
import { domainBalanceFamily } from '@/core/portfolio/domain-balance-policy'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { FundingSource, KeySource, Network } from '@/types'
import { hasConfidentialIntentsSegment, hasZcashActivity, isZcashChainId } from '../../activity'
import type { ShieldProviderDefinition } from '../../definition'
import { shieldSpendableRaw } from '../../spendable'
import type {
  ShieldAction,
  ShieldActionAvailability,
  ShieldContext,
  ShieldUnavailableReason
} from '../../types'

const available: ShieldActionAvailability = Object.freeze({ available: true })
const unavailable = (reason: ShieldUnavailableReason): ShieldActionAvailability =>
  Object.freeze({ available: false, reason })

function zcashChain(ctx: ShieldContext): ChainDefinition | undefined {
  return ctx.account?.networks
    .map(entry => entry.chain)
    .find(chain => chain.id === getZcashChainId(ctx.network))
}

function hardwareKey(ctx: ShieldContext): KeySource | undefined {
  if (ctx.keySource && isZcashHardwareKeySource(ctx.keySource)) return ctx.keySource
  const source = ctx.account?.walletSource
  if (source?.kind !== 'hardware') return ctx.keySource
  return isZcashHardwareKeySource(source.hardware.vendor) ? source.hardware.vendor : ctx.keySource
}

function canSign(
  chain: ChainDefinition | undefined,
  action: 'native-transfer' | 'shield'
): boolean {
  return (
    chain?.capabilities.signing.status === 'available' &&
    chain.capabilities.transaction.status === 'available' &&
    chain.capabilities.transaction.actions.includes(action)
  )
}

export function zcashNativeActions(ctx: ShieldContext) {
  const chain = zcashChain(ctx)
  const keySource = hardwareKey(ctx)
  const canSignTransfer = canSign(chain, 'native-transfer')
  const canSpendTransparent = !getFundingSourceUnavailableReason(keySource, 'transparent')
  return {
    canSendPublic: canSignTransfer && canSpendTransparent,
    canSendShield: canSignTransfer && !getFundingSourceUnavailableReason(keySource, 'shielded'),
    canReceive: chain?.capabilities.address.status === 'available',
    canShield: canSpendTransparent && canSign(chain, 'shield')
  }
}

function productHasZcash(network: Network, enabledFlags: ShieldContext['enabledFlags']): boolean {
  if (!isNewWalletFamilyEnabled('zcash', enabledFlags)) return false
  return createAddressGatedChainRegistry(createInitialProductChainRegistry(network), enabledFlags)
    .list()
    .some(chain => chain.family === 'zcash')
}

export function canFundZcashShieldSwap(input: {
  readonly account: ShieldContext['account']
  readonly network: Network
  readonly enabledFlags: ShieldContext['enabledFlags']
  readonly keySource: KeySource | undefined
  readonly fundingSource: FundingSource
}): boolean {
  const { account, network, enabledFlags, keySource, fundingSource } = input
  if (network !== 'mainnet' || getFundingSourceUnavailableReason(keySource, fundingSource)) {
    return false
  }
  if (!account || !productHasZcash(network, enabledFlags)) return false
  if (!account.networks.some(entry => entry.chain.family === 'zcash')) return false
  const settlementChainId = getEvmNetworkConfigs(network)[0]?.chainId
  const evmEnabled = resolveEvmFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  if (supportsEvmPrivateExecution(account.walletSource)) {
    return evmEnabled && account.networks.some(entry => entry.chain.id === settlementChainId)
  }
  if (!supportsLedgerNativeZecConfidentialSwap(account.walletSource)) return false
  if (!account.networks.some(entry => entry.chain.id === getZcashChainId(network))) return false
  const nearEnabled = resolveNearFeatureRuntimePolicy(enabledFlags).newOperationsEnabled
  const nearChainId = getNearNetworkConfig(network).chainId
  return account.networks.some(
    ({ chain }) =>
      (evmEnabled && chain.family === 'evm') || (nearEnabled && chain.id === nearChainId)
  )
}

function nativePreferred(input: {
  readonly nativeAvailable?: boolean
  readonly nativeFunded?: boolean
  readonly confidentialFunded?: boolean
  readonly action: ShieldAction
}): boolean {
  return Boolean(
    input.nativeAvailable &&
    (input.action === 'shield' || input.nativeFunded || !input.confidentialFunded)
  )
}

export const zcashShield = {
  id: 'zcash-shield',
  order: 1,
  availability: { networks: ['mainnet', 'testnet'], dappExposed: false },
  features: {
    shieldAmount: 'all-shieldable',
    memo: true,
    rotatableReceiveAddress: true,
    requiresSession: false,
    hardwareSigning: 'pczt',
    balanceSource: 'portfolio-domain',
    activityFilter: 'native-chain'
  },
  actionAvailability(action, ctx) {
    if (!ctx.account) return unavailable('no-account')
    if (!this.availability.networks.includes(ctx.network)) return unavailable('network-unsupported')
    if (!isNewWalletFamilyEnabled('zcash', ctx.enabledFlags)) return unavailable('feature-disabled')
    const actions = zcashNativeActions(ctx)
    if (!zcashChain(ctx)) return unavailable('chain-not-enabled')
    switch (action) {
      case 'shield':
        return actions.canShield ? available : unavailable('funding-source-unsupported')
      case 'unshield':
      case 'send':
        return actions.canSendShield ? available : unavailable('funding-source-unsupported')
      case 'receive':
        return actions.canReceive ? available : unavailable('chain-not-enabled')
      case 'swap':
        return canFundZcashShieldSwap({
          account: ctx.account,
          network: ctx.network,
          enabledFlags: ctx.enabledFlags,
          keySource: hardwareKey(ctx),
          fundingSource: 'shielded'
        })
          ? available
          : unavailable('signer-unsupported')
      default: {
        const exhaustive: never = action
        return exhaustive
      }
    }
  },
  supportedChains(ctx) {
    const chain = zcashChain(ctx)
    return chain ? [chain] : []
  },
  includedInGroup(chain) {
    return chain.chain.family === 'zcash'
  },
  ownsAsset(asset: PortfolioAssetView) {
    return domainBalanceFamily(asset) === 'zcash'
  },
  ownsChain: isZcashChainId,
  claimsFundingRecord() {
    return false
  },
  claimsFundingSource(source: string) {
    return source === 'shielded'
  },
  claimsAccountMode() {
    return false
  },
  quickShieldSpendableRaw(asset, nativeZec) {
    return nativeZec ? shieldSpendableRaw(asset, true) : null
  },
  claimsQuickShield(facts) {
    return facts.nativeZec && facts.canShieldNativeZcash
  },
  preference(action, input) {
    if (input.assetId && input.zcashAssetId && input.assetId !== input.zcashAssetId) return 0
    return nativePreferred({ ...input, action }) ? 100 : 0
  },
  routeParams(action): Readonly<Record<string, string>> {
    return action === 'swap' ? { shieldZecSource: 'native' } : {}
  },
  matchesActivity(item) {
    return !hasConfidentialIntentsSegment(item) && hasZcashActivity(item)
  },
  activityChainIds(network: Network) {
    return [getZcashChainId(network)]
  }
} satisfies ShieldProviderDefinition<'zcash-shield'>
