import type {
  PortfolioAssetView,
  PortfolioReadModel,
  ConfidentialPortfolioView
} from '@/core/portfolio'
import { getSolanaNetworkConfig } from '@/config/networks'
import type { AssetRegistry, AssetRegistryEntry } from '@/core/chains/registry'
import { getZcashChainId } from '@/core/chains/registry'
import {
  NEAR_WRAPPED_PROTOCOL_ASSET_ID,
  nearConfidentialPortfolioAssetId
} from '@/core/chains/near/near-portfolio-assets'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import type { Network } from '@/types'
import Big from 'big.js'

import {
  type ConfidentialPortfolioAssetMapping,
  type ConfidentialPortfolioBalance,
  CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID,
  confidentialProtocolAssetId,
  withNearConfidentialMappings
} from '@/core/portfolio/confidential-balances'

export function filterConfidentialPortfolioMappings(
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  network: Network,
  options?: Readonly<{ solana?: boolean }>
): readonly ConfidentialPortfolioAssetMapping[] {
  const zcashAssetId = `${getZcashChainId(network)}/slip44:133`
  const solanaPrefix = `${getSolanaNetworkConfig(network).chainId}/`
  return mappings.filter(
    mapping =>
      mapping.assetId.startsWith('eip155:') ||
      mapping.assetId === zcashAssetId ||
      (options?.solana === true && mapping.assetId.startsWith(solanaPrefix))
  )
}

function lookupConfidentialAsset(
  assets: AssetRegistry,
  assetId: string
): AssetRegistryEntry | undefined {
  const entry = typeof assets.inspect === 'function' ? assets.inspect(assetId) : assets.get(assetId)
  return entry && entry.verification !== 'blocked' ? entry : undefined
}

function confidentialBalanceChoice(
  balances: readonly ConfidentialPortfolioBalance[]
): ReadonlyMap<string, Readonly<{ amount: bigint; tokenId: string; priority: number }>> {
  const byProtocol = new Map<string, { amount: bigint; tokenId: string; priority: number }>()
  for (const balance of balances) {
    if (!/^(0|[1-9][0-9]*)$/.test(balance.available)) {
      throw new Error('Invalid Confidential balance')
    }
    const protocolAssetId = confidentialProtocolAssetId(balance.tokenId)
    if (!protocolAssetId) throw new Error('Invalid Confidential token ID')
    const priority = balance.tokenId.startsWith(`imt:${CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID}:`)
      ? 1
      : 0
    const current = byProtocol.get(protocolAssetId)
    if (current && current.priority === priority) {
      throw new Error('Duplicate Confidential balance')
    }
    if (!current || priority > current.priority) {
      byProtocol.set(protocolAssetId, {
        amount: BigInt(balance.available),
        tokenId: balance.tokenId,
        priority
      })
    }
  }
  return byProtocol
}

export function confidentialAvailableByProtocolAsset(
  balances: readonly ConfidentialPortfolioBalance[]
): ReadonlyMap<string, bigint> {
  return new Map(
    [...confidentialBalanceChoice(balances)].map(([protocolAssetId, row]) => [
      protocolAssetId,
      row.amount
    ])
  )
}

// Sum the same token across signer snapshots. Each signer contributes its own
// amount once; an EVM record is never reused as another signer's balance.
export function combineConfidentialSignerBalances(
  groups: readonly Readonly<{ balances: readonly ConfidentialPortfolioBalance[] }>[]
): readonly ConfidentialPortfolioBalance[] {
  const totals = new Map<string, { amount: bigint; tokenId: string; priority: number }>()
  for (const group of groups) {
    for (const [protocolAssetId, row] of confidentialBalanceChoice(group.balances)) {
      const current = totals.get(protocolAssetId)
      if (!current) {
        totals.set(protocolAssetId, {
          amount: row.amount,
          tokenId: row.tokenId,
          priority: row.priority
        })
        continue
      }
      current.amount += row.amount
      if (row.priority > current.priority) {
        current.tokenId = row.tokenId
        current.priority = row.priority
      }
    }
  }
  return Object.freeze(
    [...totals].map(([, row]) =>
      Object.freeze({ tokenId: row.tokenId, available: row.amount.toString() })
    )
  )
}

export function buildConfidentialPortfolioView(
  balances: readonly ConfidentialPortfolioBalance[],
  tokens: readonly SwapToken[],
  managedAssets: readonly IntentsManagedAsset[],
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  assets: AssetRegistry
): ConfidentialPortfolioView {
  const byProtocolId = confidentialBalanceChoice(balances)

  const tokenById = new Map(tokens.map(token => [token.assetId, token]))
  const managedById = new Map(managedAssets.map(asset => [asset.protocolAssetId, asset]))
  const portfolioMappings = withNearConfidentialMappings(
    mappings,
    [...byProtocolId.keys()],
    assetId => lookupConfidentialAsset(assets, assetId) !== undefined
  )
  const mappedById = new Map(
    portfolioMappings.map(mapping => [mapping.protocolAssetId, mapping.assetId])
  )
  const entries = [...byProtocolId].flatMap(([protocolAssetId, balance]) => {
    if (balance.amount === 0n) return []
    const token = tokenById.get(protocolAssetId)
    if (isDeprecatedIntentsToken({ assetId: protocolAssetId, symbol: token?.symbol })) return []
    const managed = managedById.get(protocolAssetId)
    const mappedAssetId = mappedById.get(protocolAssetId)
    const registered = mappedAssetId ? lookupConfidentialAsset(assets, mappedAssetId) : undefined
    // Native NEAR and wNEAR share nep141:wrap.near. Keep the registered native asset.
    const registeredNativeNear =
      protocolAssetId === NEAR_WRAPPED_PROTOCOL_ASSET_ID &&
      registered?.asset.id === nearConfidentialPortfolioAssetId(protocolAssetId)
        ? registered
        : undefined
    const assetId = registeredNativeNear?.asset.id ?? managed?.assetId ?? registered?.asset.id
    const chainId =
      registeredNativeNear?.asset.chainId ?? managed?.chainId ?? registered?.asset.chainId
    const bundledMetadata =
      registered?.source === 'bundled' &&
      assetId === registered.asset.id &&
      (!token || token.decimals === registered.metadata.decimals)
        ? registered.metadata
        : null
    const iconUrl = token ? (token.icon ?? token.coingeckoIcon ?? undefined) : undefined
    const priceUsd = token && token.price > 0 ? new Big(token.price).toFixed() : undefined
    return [
      Object.freeze({
        tokenId: balance.tokenId,
        protocolAssetId,
        availableRaw: balance.amount.toString(),
        ...(assetId ? { assetId } : {}),
        ...(chainId ? { chainId } : {}),
        ...(token
          ? {
              blockchain: token.blockchain,
              symbol: bundledMetadata?.symbol ?? token.symbol,
              name: bundledMetadata?.name ?? token.symbol,
              decimals: token.decimals,
              ...(iconUrl ? { iconUrl } : {}),
              ...(token.coingeckoId ? { coingeckoId: token.coingeckoId } : {}),
              ...(priceUsd && priceUsd.length <= 128
                ? {
                    priceUsd,
                    priceUpdatedAt: token.priceUpdatedAt
                  }
                : {})
            }
          : bundledMetadata
            ? {
                symbol: bundledMetadata.symbol,
                name: bundledMetadata.name,
                decimals: bundledMetadata.decimals,
                ...(bundledMetadata.iconUrl ? { iconUrl: bundledMetadata.iconUrl } : {})
              }
            : {})
      })
    ]
  })
  return Object.freeze({ status: 'ready', assets: Object.freeze(entries) })
}

export function projectConfidentialOnlyEvmAssets(
  model: PortfolioReadModel,
  confidential: ConfidentialPortfolioView,
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  assets: AssetRegistry
): PortfolioReadModel {
  if (confidential.status !== 'ready') return model
  const existing = new Set<string>(model.assets.map(asset => asset.asset.id))
  const mappedByProtocolId = new Map(
    mappings.map(mapping => [mapping.protocolAssetId, mapping.assetId])
  )
  const holdingCountByAssetId = new Map<string, number>()
  for (const holding of confidential.assets) {
    if (holding.assetId) {
      holdingCountByAssetId.set(
        holding.assetId,
        (holdingCountByAssetId.get(holding.assetId) ?? 0) + 1
      )
    }
  }
  const projected = confidential.assets.flatMap(holding => {
    const assetId = holding.assetId
    if (
      !assetId ||
      existing.has(assetId) ||
      mappedByProtocolId.get(holding.protocolAssetId) !== assetId ||
      holdingCountByAssetId.get(assetId) !== 1 ||
      !assetId.startsWith('eip155:')
    )
      return []
    const entry = assets.get(assetId)
    const chain = model.chains.find(item => item.chain.id === holding.chainId)
    const chainAccountIds = chain?.assets.find(
      asset => asset.chainAccountIds.length > 0
    )?.chainAccountIds
    if (
      !entry ||
      entry.asset.kind !== 'token' ||
      entry.asset.chainId !== holding.chainId ||
      entry.metadata.decimals !== holding.decimals ||
      !chain ||
      chain.chain.family !== 'evm' ||
      (chain.status !== 'ready' && chain.status !== 'partial') ||
      !chainAccountIds
    )
      return []
    existing.add(assetId)
    return [
      Object.freeze({
        asset: entry.asset,
        metadata: entry.metadata,
        source: entry.source,
        balance: Object.freeze({
          totalRaw: holding.availableRaw,
          spendableRaw: '0',
          availableRaw: '0',
          pendingRaw: '0',
          mainRaw: '0',
          privateRaw: holding.availableRaw,
          privateOnchainRaw: '0',
          confidentialRaw: holding.availableRaw
        }),
        chainAccountIds,
        freshness: confidential.freshness === 'stale' ? ('stale' as const) : ('fresh' as const),
        updatedAt: confidential.updatedAt ?? Date.now()
      }) satisfies PortfolioAssetView
    ]
  })
  if (projected.length === 0) return model
  const chains = model.chains.map(chain =>
    Object.freeze({
      ...chain,
      ...(confidential.freshness === 'stale' &&
      chain.status === 'ready' &&
      projected.some(asset => asset.asset.chainId === chain.chain.id)
        ? { status: 'partial' as const }
        : {}),
      assets: Object.freeze([
        ...chain.assets,
        ...projected.filter(asset => asset.asset.chainId === chain.chain.id)
      ])
    })
  )
  return Object.freeze({
    ...model,
    ...(confidential.freshness === 'stale' && model.status === 'ready'
      ? { status: 'partial' as const }
      : {}),
    chains: Object.freeze(chains),
    assets: Object.freeze(chains.flatMap(chain => chain.assets))
  })
}
