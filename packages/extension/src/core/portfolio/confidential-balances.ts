import type { PortfolioAssetView, PortfolioReadModel } from './portfolio-types'
import { nearOperationWalletAssetId } from '@/core/chains/near/near-portfolio-assets'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import type { Network } from '@/types/wallet'

export interface ConfidentialPortfolioBalance {
  readonly tokenId: string
  readonly available: string
}

export type ConfidentialBalanceErrorCode =
  | 'authorization_required'
  | 'account_unavailable'
  | 'access_key_unavailable'
  | 'balance_unavailable'

type ConfidentialBalanceScope = Readonly<{
  network: Network
  keyDomainId: string
  accountId: string
}>

export interface ConfidentialBalanceSource {
  refreshBalances(
    scope: ConfidentialBalanceScope,
    authorize: boolean,
    notifyPortfolio: boolean,
    allowInteraction?: boolean
  ): Promise<readonly (ConfidentialPortfolioBalance & Readonly<{ source: string }>)[]>
}

export type RefreshConfidentialBalance = (
  context: Readonly<{
    coordinator: ConfidentialBalanceSource
    isCurrentBalanceScope: (scope: ConfidentialBalanceScope) => Promise<boolean>
  }>,
  request: Readonly<{
    scope: ConfidentialBalanceScope
    authorize: boolean
    automatic?: boolean
  }>
) => ReturnType<ConfidentialBalanceSource['refreshBalances']>

export interface ConfidentialPortfolioAssetMapping {
  readonly assetId: string
  readonly protocolAssetId: string
}

// Mainnet uses this shared treasury namespace; arbitrary IMT suffix matches are not equivalent assets.
// https://docs.near-intents.org/integration/market-makers/confidential-intents
export const CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID =
  '51e8f94d77b5e90dc9852ca6113771e11e8382ce69473a75e313e41665de7cbe'

export function confidentialPrivateTokenId(protocolAssetId: string): string {
  return `imt:${CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID}:${protocolAssetId}`
}

export function confidentialProtocolAssetId(tokenId: string): string | null {
  const treasuryPrefix = `imt:${CONFIDENTIAL_PRIVATE_TREASURY_ACCOUNT_ID}:`
  if (!tokenId.startsWith(treasuryPrefix)) return tokenId || null
  const protocolAssetId = tokenId.slice(treasuryPrefix.length)
  return protocolAssetId || null
}

export function withNearConfidentialMappings(
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  protocolAssetIds: readonly string[],
  hasAsset: (assetId: string) => boolean
): readonly ConfidentialPortfolioAssetMapping[] {
  const usedProtocolIds = new Set(mappings.map(mapping => mapping.protocolAssetId))
  const usedAssetIds = new Set(mappings.map(mapping => mapping.assetId))
  const extra: ConfidentialPortfolioAssetMapping[] = []
  for (const protocolAssetId of protocolAssetIds) {
    if (usedProtocolIds.has(protocolAssetId)) continue
    const assetId = nearOperationWalletAssetId(protocolAssetId)
    if (!assetId || usedAssetIds.has(assetId) || !hasAsset(assetId)) continue
    usedProtocolIds.add(protocolAssetId)
    usedAssetIds.add(assetId)
    extra.push(Object.freeze({ assetId, protocolAssetId }))
  }
  return extra.length === 0 ? mappings : Object.freeze([...mappings, ...extra])
}

export function getConfidentialAvailableForAsset(
  balances: readonly ConfidentialPortfolioBalance[],
  protocolAssetId: string
): string | null {
  const row =
    balances.find(balance => balance.tokenId === confidentialPrivateTokenId(protocolAssetId)) ??
    balances.find(balance => balance.tokenId === protocolAssetId)
  return row && /^(0|[1-9][0-9]*)$/.test(row.available) ? row.available : null
}

export function confidentialBalanceChoice(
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

function mergeAsset(
  asset: PortfolioAssetView,
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  balances: readonly ConfidentialPortfolioBalance[],
  snapshot?: Readonly<{ freshness: 'fresh' | 'stale'; updatedAt: number }>
): PortfolioAssetView {
  const mapping = mappings.find(candidate => candidate.assetId === asset.asset.id)
  if (!mapping || asset.balance.mainRaw === undefined || asset.balance.privateRaw === undefined) {
    return asset
  }
  const confidentialRaw = isDeprecatedIntentsToken({ assetId: mapping.protocolAssetId })
    ? '0'
    : (getConfidentialAvailableForAsset(balances, mapping.protocolAssetId) ?? '0')
  const previousConfidential = BigInt(asset.balance.confidentialRaw ?? '0')
  const privateOnchain = BigInt(
    asset.balance.privateOnchainRaw ??
      (BigInt(asset.balance.privateRaw) - previousConfidential).toString()
  )
  const nextConfidential = BigInt(confidentialRaw)
  const delta = nextConfidential - previousConfidential
  const addDelta = (raw: string) => (BigInt(raw) + delta).toString()
  return Object.freeze({
    ...asset,
    ...(snapshot?.freshness === 'stale'
      ? {
          freshness: 'stale' as const,
          updatedAt:
            typeof asset.updatedAt === 'number'
              ? Math.min(asset.updatedAt, snapshot.updatedAt)
              : snapshot.updatedAt
        }
      : {}),
    balance: Object.freeze({
      ...asset.balance,
      totalRaw: addDelta(asset.balance.totalRaw),
      privateRaw: (privateOnchain + nextConfidential).toString(),
      privateOnchainRaw: privateOnchain.toString(),
      confidentialRaw: nextConfidential.toString()
    })
  })
}

export function mergeConfidentialBalancesIntoPortfolio(
  model: PortfolioReadModel,
  mappings: readonly ConfidentialPortfolioAssetMapping[],
  balances: readonly ConfidentialPortfolioBalance[],
  snapshot?: Readonly<{ freshness: 'fresh' | 'stale'; updatedAt: number }>
): PortfolioReadModel {
  const portfolioMappings = withNearConfidentialMappings(
    mappings,
    balances.flatMap(balance => {
      const protocolAssetId = confidentialProtocolAssetId(balance.tokenId)
      return protocolAssetId ? [protocolAssetId] : []
    }),
    assetId => model.assets.some(asset => asset.asset.id === assetId)
  )
  const assets = model.assets.map(asset => mergeAsset(asset, portfolioMappings, balances, snapshot))
  const byId = new Map(assets.map(asset => [asset.asset.id, asset]))
  const chains = model.chains.map(chain =>
    Object.freeze({
      ...chain,
      assets: Object.freeze(chain.assets.map(asset => byId.get(asset.asset.id) ?? asset)),
      ...(snapshot?.freshness === 'stale' &&
      chain.status === 'ready' &&
      chain.assets.some(asset => byId.get(asset.asset.id)?.freshness === 'stale')
        ? { status: 'partial' as const }
        : {})
    })
  )
  return Object.freeze({
    ...model,
    assets: Object.freeze(assets),
    chains: Object.freeze(chains),
    ...(snapshot?.freshness === 'stale' &&
    model.status === 'ready' &&
    chains.some(chain => chain.status === 'partial')
      ? { status: 'partial' as const }
      : {})
  })
}

export function excludeDeprecatedConfidentialAssets(model: PortfolioReadModel): PortfolioReadModel {
  const confidential = model.confidential
  if (!confidential) return model
  const hidden = confidential.assets.filter(asset =>
    isDeprecatedIntentsToken({ assetId: asset.protocolAssetId, symbol: asset.symbol })
  )
  if (hidden.length === 0) return model
  const visible = confidential.assets.filter(asset => !hidden.includes(asset))
  const hiddenMappings = new Map(
    hidden.flatMap(asset =>
      asset.assetId
        ? [
            [
              asset.assetId,
              {
                assetId: asset.assetId,
                protocolAssetId:
                  visible.find(current => current.assetId === asset.assetId)?.protocolAssetId ??
                  asset.protocolAssetId
              }
            ] as const
          ]
        : []
    )
  )
  // Replace only the projected Shield portion; public and private on-chain balances stay intact.
  const projected = mergeConfidentialBalancesIntoPortfolio(
    model,
    [...hiddenMappings.values()],
    visible.map(asset => ({ tokenId: asset.tokenId, available: asset.availableRaw }))
  )
  return Object.freeze({
    ...projected,
    confidential: Object.freeze({ ...confidential, assets: Object.freeze(visible) })
  })
}
