import type { EvmNetworkConfig } from '@/config/networks'
import { getEvmAssetDefinitions } from '@/core/chains/registry/product-chain-definitions'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'
import {
  decodeNearContractId,
  isNearPortfolioContractId
} from '@/core/chains/near/near-portfolio-assets'
import type { DetectedNearAssetRecord } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import type { Network } from '@/types'

type ManagedTokenSource = 'bundled' | 'intents' | 'detected' | 'custom'

export interface ManagedTokenRow {
  readonly assetId: string
  readonly chainId: string
  readonly reference: string
  readonly blockchain?: string
  readonly metadata: Readonly<{
    readonly name: string
    readonly symbol: string
    readonly decimals: number
    readonly iconUrl?: string
  }>
  readonly source: ManagedTokenSource
  readonly catalogAsset?: IntentsManagedAsset
  readonly removableAsset?: UserEvmAssetRecord
  readonly registered: boolean
}

export interface ManagedNearToken {
  readonly assetId: string
  readonly chainId: string
  readonly contractId: string
  readonly metadata: Readonly<{
    readonly name: string
    readonly symbol: string
    readonly decimals: number
  }>
  readonly source: 'bundled' | 'detected'
}

export function buildManagedNearTokens(
  network: Network,
  detectedAssets: readonly DetectedNearAssetRecord[],
  enabled: boolean
): readonly ManagedNearToken[] {
  if (!enabled) return Object.freeze([])
  const bundled = getBundledInitialProductAssetDefinitions(network).flatMap(asset =>
    asset.kind === 'token' && asset.namespace === 'nep141' && asset.chainId.startsWith('near:')
      ? [
          Object.freeze({
            assetId: `${asset.chainId}/nep141:${asset.reference}`,
            chainId: asset.chainId,
            contractId: asset.reference,
            metadata: Object.freeze({
              name: asset.metadata.name,
              symbol: asset.metadata.symbol,
              decimals: asset.metadata.decimals
            }),
            source: 'bundled' as const
          })
        ]
      : []
  )
  const bundledIds = new Set<string>(bundled.map(token => token.assetId))
  return Object.freeze([
    ...bundled,
    ...detectedAssets.flatMap(asset =>
      asset.chainId.startsWith('near:') && !bundledIds.has(asset.assetId)
        ? [
            Object.freeze({
              assetId: asset.assetId,
              chainId: asset.chainId,
              contractId: asset.contractId,
              metadata: asset.metadata,
              source: 'detected' as const
            })
          ]
        : []
    )
  ])
}

const TOKEN_ORDER = ['USDC', 'USDT'] as const

/** NEAR Manage Tokens lists chain NEP-141 assets, including omft and omdep contracts. Native gas stays out. */
function includeManagedCatalogAsset(asset: IntentsManagedAsset): boolean {
  if (!asset.chainId.startsWith('near:')) return true
  if (asset.namespace !== 'nep141') return false
  return isNearPortfolioContractId(decodeNearContractId(asset.reference))
}

export function buildManagedTokenRows(input: {
  readonly networks: readonly EvmNetworkConfig[]
  readonly userAssets: readonly UserEvmAssetRecord[]
  readonly detectedAssets: readonly DetectedEvmAssetRecord[]
  readonly catalogAssets: readonly IntentsManagedAsset[]
  readonly protocolAssetIds: ReadonlySet<string>
  /** NEAR rows the wallet already shows or the user explicitly enabled. */
  readonly enabledAssetIds?: ReadonlySet<string>
  readonly nearTokens?: readonly ManagedNearToken[]
}): readonly ManagedTokenRow[] {
  const networkByChainId = new Map<string, EvmNetworkConfig>(
    input.networks.map(network => [network.chainId, network])
  )
  const local: ManagedTokenRow[] = [
    ...input.userAssets.map(asset => ({
      assetId: asset.assetId,
      chainId: asset.chainId,
      reference: asset.contractAddress,
      blockchain: networkByChainId.get(asset.chainId)?.iconChain,
      metadata: asset.metadata,
      source: asset.source === 'intents-catalog' ? ('intents' as const) : ('custom' as const),
      ...(asset.source === 'user-added' ? { removableAsset: asset } : {}),
      registered: true
    })),
    ...input.detectedAssets.map(asset => ({
      assetId: asset.assetId,
      chainId: asset.chainId,
      reference: asset.contractAddress,
      blockchain: networkByChainId.get(asset.chainId)?.iconChain,
      metadata: asset.metadata,
      source: 'detected' as const,
      registered: true
    })),
    ...(input.nearTokens ?? []).map(asset => ({
      assetId: asset.assetId,
      chainId: asset.chainId,
      reference: asset.contractId,
      blockchain: 'near',
      metadata: asset.metadata,
      source: asset.source,
      registered: true
    })),
    ...input.networks.flatMap(network =>
      getEvmAssetDefinitions(network).flatMap(asset => {
        if (asset.namespace !== 'erc20') return []
        const reference = asset.reference.toLowerCase()
        return [
          {
            assetId: `${asset.chainId}/${asset.namespace}:${reference}`,
            chainId: asset.chainId,
            reference,
            blockchain: network.iconChain,
            metadata: asset.metadata,
            source: 'bundled' as const,
            registered: true
          }
        ]
      })
    )
  ]
  const localById = new Map(local.map(asset => [asset.assetId, asset]))
  const rows: ManagedTokenRow[] = input.catalogAssets
    .filter(includeManagedCatalogAsset)
    .map(catalogAsset => {
      const existing = localById.get(catalogAsset.assetId)
      if (existing) localById.delete(catalogAsset.assetId)
      const nearCatalog = catalogAsset.chainId.startsWith('near:')
      return {
        assetId: catalogAsset.assetId,
        chainId: catalogAsset.chainId,
        reference: catalogAsset.reference,
        blockchain: catalogAsset.blockchain,
        metadata: existing?.metadata ?? {
          name: catalogAsset.symbol,
          symbol: catalogAsset.symbol,
          decimals: catalogAsset.decimals,
          ...(catalogAsset.iconUrl ? { iconUrl: catalogAsset.iconUrl } : {})
        },
        source: existing?.source === 'bundled' ? 'bundled' : 'intents',
        catalogAsset,
        registered:
          existing !== undefined ||
          (nearCatalog
            ? input.enabledAssetIds?.has(catalogAsset.assetId) === true
            : catalogAsset.management === 'protocol' &&
              input.protocolAssetIds.has(catalogAsset.assetId))
      }
    })
  rows.push(...localById.values())
  return Object.freeze(
    rows.sort((left, right) => {
      const leftIndex = TOKEN_ORDER.indexOf(
        left.metadata.symbol.toUpperCase() as (typeof TOKEN_ORDER)[number]
      )
      const rightIndex = TOKEN_ORDER.indexOf(
        right.metadata.symbol.toUpperCase() as (typeof TOKEN_ORDER)[number]
      )
      if (leftIndex !== rightIndex) {
        if (leftIndex === -1) return 1
        if (rightIndex === -1) return -1
        return leftIndex - rightIndex
      }
      const symbol = left.metadata.symbol.localeCompare(right.metadata.symbol, undefined, {
        sensitivity: 'base'
      })
      return symbol || left.chainId.localeCompare(right.chainId)
    })
  )
}

export function filterManagedTokenRows(
  rows: readonly ManagedTokenRow[],
  selectedChainId: string | null,
  searchQuery: string
): readonly ManagedTokenRow[] {
  const reference = searchQuery.trim()
  const query = reference.toLowerCase()
  return rows.filter(asset => {
    if (selectedChainId && asset.chainId !== selectedChainId) return false
    if (!query) return true
    if (
      asset.metadata.symbol.toLowerCase().includes(query) ||
      asset.metadata.name.toLowerCase().includes(query)
    )
      return true
    if (asset.catalogAsset?.namespace === 'token') return asset.reference === reference
    if (asset.catalogAsset?.namespace === 'nep141') {
      return asset.reference.toLowerCase().replace(/%5f/g, '_') === query.replace(/%5f/g, '_')
    }
    return asset.reference.toLowerCase() === query
  })
}
