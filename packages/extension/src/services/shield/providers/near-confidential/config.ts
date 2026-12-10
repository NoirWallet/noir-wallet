import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { isNonZeroEvmHex } from '@/services/clients/near-intents/address'
import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import type { PortfolioAssetView } from '@/core/portfolio'
import { domainBalanceFamily } from '@/core/portfolio/domain-balance-policy'
import { hasConfidentialIntentsSegment, isConfidentialFundingRecord } from '../../activity'
import type { ShieldProviderDefinition } from '../../definition'
import { shieldSpendableRaw } from '../../spendable'
import type { ShieldActionAvailability, ShieldContext, ShieldUnavailableReason } from '../../types'

const available: ShieldActionAvailability = Object.freeze({ available: true })
const unavailable = (reason: ShieldUnavailableReason): ShieldActionAvailability =>
  Object.freeze({ available: false, reason })

function shieldTransferChainIds(
  account: ShieldContext['account'],
  mainnet: boolean
): readonly string[] {
  if (!mainnet || !account || !supportsEvmConfidentialShield(account.walletSource)) return []
  return account.networks.flatMap(({ chain, addresses }) =>
    chain.family === 'evm' &&
    chain.network.kind === 'mainnet' &&
    chain.capabilities.transaction.status === 'available' &&
    addresses.some(
      ({ preferredForReceive, value }) => preferredForReceive && isNonZeroEvmHex(value)
    )
      ? [chain.id]
      : []
  )
}

function hasPreferredNearAddress(account: NonNullable<ShieldContext['account']>): boolean {
  return account.networks.some(
    network =>
      network.chain.family === 'near' &&
      network.chain.id === NEAR_MAINNET_CHAIN_ID &&
      network.addresses.some(address => address.preferredForReceive && address.value.length > 0)
  )
}

export function canManageNearConfidential(ctx: ShieldContext): boolean {
  if (ctx.network !== 'mainnet' || !ctx.account) return false
  if (shieldTransferChainIds(ctx.account, true).length > 0) return true
  const kind = resolveShieldLoginKind(
    { walletSource: ctx.account.walletSource, accountIndex: ctx.account.accountIndex },
    ctx.nearMessageKey
  )
  if (kind === 'near' || kind === 'near-ledger') return hasPreferredNearAddress(ctx.account)
  if (kind === 'evm') return shieldTransferChainIds(ctx.account, true).length > 0
  return false
}

function nativePreferred(input: {
  readonly action: string
  readonly nativeAvailable?: boolean
  readonly nativeFunded?: boolean
  readonly confidentialFunded?: boolean
}): boolean {
  return Boolean(
    input.nativeAvailable &&
    (input.action === 'shield' || input.nativeFunded || !input.confidentialFunded)
  )
}

export const nearConfidentialShield = {
  id: 'near-confidential',
  order: 0,
  availability: { networks: ['mainnet'], dappExposed: true },
  features: {
    shieldAmount: 'exact',
    memo: false,
    rotatableReceiveAddress: false,
    requiresSession: true,
    hardwareSigning: 'message',
    balanceSource: 'remote-holdings',
    activityFilter: 'confidential-intents'
  },
  actionAvailability(action, ctx) {
    if (!ctx.account) return unavailable('no-account')
    if (!this.availability.networks.includes(ctx.network)) return unavailable('network-unsupported')
    if (!canManageNearConfidential(ctx)) return unavailable('identity-unavailable')
    switch (action) {
      case 'shield':
      case 'unshield':
      case 'send':
      case 'receive':
      case 'swap':
        return available
      default: {
        const exhaustive: never = action
        return exhaustive
      }
    }
  },
  supportedChains(ctx) {
    const nearEnabled = ctx.enabledFlags.includes(NEAR_CHAIN_FEATURE_FLAG)
    return (ctx.account?.networks ?? []).flatMap(({ chain }) =>
      chain.network.kind === 'mainnet' &&
      (chain.family === 'evm' ||
        (nearEnabled &&
          chain.family === 'near' &&
          chain.capabilities.transaction.status === 'available'))
        ? [chain]
        : []
    )
  },
  includedInGroup(chain, input) {
    return (
      chain.chain.network.kind === 'mainnet' &&
      (chain.chain.family === 'evm' ||
        (input.nearEnabled &&
          chain.chain.family === 'near' &&
          chain.chain.capabilities.transaction.status === 'available'))
    )
  },
  ownsAsset(asset: PortfolioAssetView) {
    const family = domainBalanceFamily(asset)
    return family === 'evm' || family === 'near'
  },
  ownsChain() {
    return false
  },
  claimsFundingRecord: isConfidentialFundingRecord,
  claimsFundingSource() {
    return false
  },
  claimsAccountMode(mode: string) {
    return mode === 'Confidential'
  },
  quickShieldSpendableRaw(asset, nativeZec) {
    return shieldSpendableRaw(asset, nativeZec)
  },
  claimsQuickShield(facts) {
    return facts.nearEligibleAsset
  },
  preference(action, input) {
    if (!input.assetId || !input.zcashAssetId || input.assetId !== input.zcashAssetId) return 80
    return nativePreferred({ ...input, action }) ? 0 : 90
  },
  matchesActivity: hasConfidentialIntentsSegment
} satisfies ShieldProviderDefinition<'near-confidential'>
