import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import { getZcashChainId } from '@/core/chains/registry'
import { getConfidentialAvailableForAsset } from '@/core/portfolio/confidential-balances'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { ShieldFundingAsset } from '@/services/confidential/shield-transfer'
import type { Network } from '@/types/wallet'
import {
  matchesShieldScope,
  type ShieldEligibility,
  type ShieldSwapSourceContext
} from '../provider-types'
import { resolveShieldLoginKind, type ShieldLoginKind } from '@/core/accounts/confidential-identity'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import {
  NEAR_MAINNET_CHAIN_ID,
  nearOperationWalletAssetId
} from '@/core/chains/near/near-portfolio-assets'

export function accountShieldLoginKind(
  account: AccountNetworksView | null | undefined,
  facts?: NearMessageKeyFacts | null
): ShieldLoginKind {
  if (!account) return 'unavailable'
  return resolveShieldLoginKind(
    {
      walletSource: account.walletSource,
      accountIndex: account.accountIndex
    },
    facts
  )
}

export function nearShieldKeyUnsupported(
  account: AccountNetworksView | null | undefined,
  facts?: NearMessageKeyFacts | null
): boolean {
  return accountShieldLoginKind(account, facts) === 'near-key-unsupported'
}

function hasPreferredNearMainnetAddress(account: AccountNetworksView): boolean {
  return account.networks.some(
    network =>
      network.chain.family === 'near' &&
      network.chain.id === NEAR_MAINNET_CHAIN_ID &&
      network.chain.network.kind === 'mainnet' &&
      network.addresses.some(address => address.preferredForReceive && address.value.length > 0)
  )
}

/**
 * Whether this account can connect NEAR Confidential Shield.
 */
export function canAuthorizeNearConfidentialShield(
  account: AccountNetworksView | null | undefined,
  mainnet: boolean,
  facts?: NearMessageKeyFacts | null
): boolean {
  if (!mainnet || !account) return false
  const kind = accountShieldLoginKind(account, facts)
  if (kind === 'near') return hasPreferredNearMainnetAddress(account)
  if (kind === 'evm') return getShieldTransferChainIds(account, true).length > 0
  return false
}

export function getShieldTransferChainIds(
  account: AccountNetworksView | null,
  mainnet: boolean
): readonly string[] {
  if (!mainnet || !account || !supportsEvmConfidentialShield(account.walletSource)) return []
  return account.networks.flatMap(({ chain, addresses }) =>
    chain.family === 'evm' &&
    chain.network.kind === 'mainnet' &&
    chain.capabilities.transaction.status === 'available' &&
    addresses.some(
      ({ preferredForReceive, value }) =>
        preferredForReceive && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value)
    )
      ? [chain.id]
      : []
  )
}

export function isConfidentialZecAsset(asset: ShieldFundingAsset, network: Network): boolean {
  const chainId = getZcashChainId(network)
  const assetId = `${chainId}/slip44:133`
  return (
    asset.chain.chain.family === 'zcash' &&
    (!asset.chain.chain.network || asset.chain.chain.network.kind === network) &&
    asset.chain.chain.id === chainId &&
    asset.asset.asset.id === assetId &&
    asset.managed.chainId === chainId &&
    asset.managed.assetId === assetId &&
    asset.managed.protocolAssetId === ZEC_ZCASH_ASSET
  )
}

export function isConfidentialTransferAsset(item: ShieldFundingAsset, network: Network): boolean {
  const { chain } = item.chain
  if (
    (chain.network && chain.network.kind !== network) ||
    chain.capabilities.transaction.status !== 'available' ||
    item.asset.asset.chainId !== chain.id ||
    item.managed.assetId !== item.asset.asset.id ||
    item.managed.chainId !== chain.id ||
    !item.managed.protocolAssetId
  )
    return false
  if (chain.family === 'zcash') return isConfidentialZecAsset(item, network)
  if (chain.family === 'near') {
    return (
      network === 'mainnet' &&
      chain.id === NEAR_MAINNET_CHAIN_ID &&
      nearOperationWalletAssetId(item.managed.protocolAssetId) === item.asset.asset.id
    )
  }
  return chain.family === 'evm' && item.managed.protocolAssetId !== ZEC_ZCASH_ASSET
}

export function shieldFundingAvailableRaw(
  asset: ShieldFundingAsset | null,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
): string {
  const listed =
    asset && balances
      ? getConfidentialAvailableForAsset(balances, asset.managed.protocolAssetId)
      : null
  if (asset?.chain.chain.family === 'near') {
    const raw = asset.asset.balance.confidentialRaw
    // The portfolio figure can still include an unconfirmed Shield Send reservation.
    if (typeof raw === 'string' && /^(?:0|[1-9][0-9]*)$/.test(raw)) {
      if (listed === null) return raw
      return BigInt(raw) < BigInt(listed) ? raw : listed
    }
  }
  return listed ?? '0'
}

function isEligible({
  account,
  network,
  facts,
  asset,
  assetId,
  operation
}: ShieldEligibility): boolean {
  if (!canAuthorizeNearConfidentialShield(account, network === 'mainnet', facts)) return false
  if (!asset) return assetId === undefined
  if (asset.chain.chain.network?.kind !== network || !isConfidentialTransferAsset(asset, network))
    return false
  if (
    assetId !== undefined &&
    asset.asset.asset.id !== assetId &&
    asset.managed.protocolAssetId !== assetId
  )
    return false
  if (operation !== 'shield') return true
  return (
    account?.networks.some(
      ({ chain }) => chain.id === asset.chain.chain.id && chain.network.kind === network
    ) ?? false
  )
}

function selectConfidentialFundingSource(
  assets: readonly ShieldFundingAsset[],
  assetId: string,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
) {
  const asset =
    assets.find(item => item.managed.protocolAssetId === assetId) ??
    assets.find(item => item.asset.asset.id === assetId)
  return asset ? { asset, availableRaw: shieldFundingAvailableRaw(asset, balances) } : null
}

export const nearConfidentialProvider = {
  id: 'near-confidential',
  isEligible,
  selectFundingAsset: selectConfidentialFundingSource,
  fundedAssets(
    assets: readonly ShieldFundingAsset[],
    balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
  ) {
    return balances
      ? assets.filter(asset => BigInt(shieldFundingAvailableRaw(asset, balances)) > 0n)
      : []
  },
  selectSwapSource(
    context: ShieldSwapSourceContext,
    choices: readonly ShieldFundingAsset[],
    assetId: string | null
  ): ShieldFundingAsset | null {
    if (!matchesShieldScope(context)) return null
    const asset =
      assetId === null
        ? choices[0]
        : choices.find(
            item => item.asset.asset.id === assetId || item.managed.protocolAssetId === assetId
          )
    return asset &&
      isEligible({ ...context, operation: 'swap', asset, assetId: assetId ?? undefined })
      ? asset
      : null
  }
} as const
