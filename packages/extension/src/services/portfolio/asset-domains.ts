import Big from '@/lib/big'
import { readNearMoveDomainRaw } from '@/core/chains/near/near-incognito-move'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import {
  chainIncludedInDomainProjection,
  chainSupportsPortfolioAction,
  chainSupportsPortfolioDomain,
  domainBalanceFamily,
  embeddedConfidentialRaw,
  portfolioUsesIndependentConfidentialValuation,
  selectDomainBalanceRaw,
  type PortfolioDomain
} from '@/core/portfolio/domain-balance-policy'
import {
  getNearConfidentialChainId,
  summarizeNearConfidentialHoldings,
  type NearConfidentialSummary
} from '@/core/portfolio/near-confidential-holdings'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'

export type AssetDomain = PortfolioDomain
export type TransferDomain = Exclude<AssetDomain, 'all'>

export function getTransferDomainBalanceRaw(
  asset: PortfolioAssetView,
  domain: TransferDomain
): string | null {
  if (asset.asset.chainId.startsWith('near:')) {
    return readNearMoveDomainRaw(asset.balance, domain)
  }
  if (
    domain === 'shield' &&
    asset.asset.chainId.startsWith('eip155:') &&
    asset.balance.confidentialRaw === undefined
  ) {
    return null
  }
  return getAssetDomainRaw(asset, domain)
}

export type ShieldProvider = 'near-confidential' | 'zcash-shield'

export function getAssetShieldProvider(asset: PortfolioAssetView): ShieldProvider | null {
  const family = domainBalanceFamily(asset)
  switch (family) {
    case 'evm':
    case 'near':
      return 'near-confidential'
    case 'zcash':
      return 'zcash-shield'
    case 'bitcoin':
    case 'solana':
    case 'tron':
    case 'other':
      return null
    default: {
      const unsupported: never = family
      throw new Error(`Unsupported domain balance family: ${JSON.stringify(unsupported)}`)
    }
  }
}

function completeRawParts(totalRaw: string, parts: readonly (string | undefined)[]): boolean {
  return (
    parts.every(part => part !== undefined) &&
    parts.reduce<bigint>((sum, part) => sum + BigInt(part ?? '0'), 0n) === BigInt(totalRaw)
  )
}

export function getAssetDomainRaw(asset: PortfolioAssetView, domain: AssetDomain): string | null {
  // NEAR splits stay on the portfolio policy. Zcash public raw includes Bonsai.
  if (domainBalanceFamily(asset) !== 'zcash') return selectDomainBalanceRaw(asset, domain)
  const { balance } = asset
  if (domain === 'all') return balance.totalRaw
  if (domain === 'private') return '0'
  const bonsai = balance.bonsaiRaw ?? '0'
  if (!completeRawParts(balance.totalRaw, [balance.transparentRaw, balance.shieldedRaw, bonsai])) {
    return null
  }
  if (domain === 'public') return (BigInt(balance.transparentRaw!) + BigInt(bonsai)).toString()
  return balance.shieldedRaw ?? null
}

export function selectHomeActionSource(
  model: PortfolioReadModel | null,
  domain: 'public' | 'private',
  action: 'send' | 'swap'
): Readonly<{ asset: PortfolioAssetView; chain: PortfolioChainView }> | null {
  if (!model) return null
  const candidates = model.assets.flatMap(asset => {
    const chain = model.chains.find(item => item.chain.id === asset.asset.chainId)
    if (!chain || !chainSupportsPortfolioDomain(chain.chain.family, domain)) return []
    if (chain.chain.capabilities.transaction.status !== 'available') return []
    if (!chainSupportsPortfolioAction(chain.chain.family, action)) return []
    const raw = getAssetDomainRaw(asset, domain)
    return raw === null ? [] : [{ asset, chain, raw }]
  })
  const selected = candidates.find(item => BigInt(item.raw) > 0n) ?? candidates[0]
  return selected ? { asset: selected.asset, chain: selected.chain } : null
}

function projectDisplayAsset(
  asset: PortfolioAssetView,
  totalRaw: string,
  pendingRaw = '0'
): PortfolioAssetView {
  return Object.freeze({
    ...asset,
    balance: Object.freeze({ ...asset.balance, totalRaw, pendingRaw })
  })
}

// Solana balances reach Shield only as NEAR Confidential holdings. A Solana chain with a holding
// stays in the Shield view without on-chain rows, so the holding renders under it.
function listShieldHoldingOnlyChainIds(model: PortfolioReadModel): readonly string[] {
  const held = new Set(
    model.confidential?.status === 'ready'
      ? model.confidential.assets.flatMap(asset =>
          BigInt(asset.availableRaw) > 0n ? [getNearConfidentialChainId(asset)] : []
        )
      : []
  )
  return model.chains
    .filter(chain => chain.chain.family === 'solana' && held.has(chain.chain.id))
    .map(chain => chain.chain.id)
}

export function publicZecRows(asset: PortfolioAssetView) {
  const { transparentRaw, bonsaiRaw, transparentPendingRaw, bonsaiPendingRaw } = asset.balance
  if (transparentRaw === undefined || bonsaiRaw === undefined) return undefined
  const bonsai = {
    source: 'bonsai',
    asset: projectDisplayAsset(asset, bonsaiRaw, bonsaiPendingRaw)
  } as const
  const legacy = {
    source: 'transparent',
    asset: projectDisplayAsset(asset, transparentRaw, transparentPendingRaw)
  } as const
  return BigInt(transparentRaw) > BigInt(bonsaiRaw) ? [legacy, bonsai] : [bonsai, legacy]
}

export function projectPortfolioForDomain(
  model: PortfolioReadModel,
  domain: AssetDomain,
  options: Readonly<{ evmPrivateAvailable?: boolean; evmShieldAvailable?: boolean }> = {}
): PortfolioReadModel {
  // Display-only: projected totals must never be passed to transaction preparation.
  if (domain === 'all') return model
  const shieldHoldingChains = new Set(
    domain === 'shield' ? listShieldHoldingOnlyChainIds(model) : []
  )
  const projected = new Map<string, PortfolioAssetView>()
  for (const asset of model.assets) {
    if (shieldHoldingChains.has(asset.asset.chainId)) continue
    const raw = getAssetDomainRaw(asset, domain)
    if (raw === null) continue
    if (
      raw === '0' &&
      (domain === 'shield'
        ? (options.evmShieldAvailable ?? options.evmPrivateAvailable)
        : options.evmPrivateAvailable) === false &&
      domainBalanceFamily(asset) === 'evm' &&
      domain !== 'public'
    )
      continue
    projected.set(asset.asset.id, projectDisplayAsset(asset, raw))
  }
  const chains = model.chains
    .filter(
      chain =>
        chainIncludedInDomainProjection(chain.chain.family, domain) ||
        shieldHoldingChains.has(chain.chain.id)
    )
    .map(chain =>
      Object.freeze({
        ...chain,
        assets: Object.freeze(
          chain.assets.flatMap(asset => {
            const view = projected.get(asset.asset.id)
            return view ? [view] : []
          })
        )
      })
    )
  const status =
    chains.length === 0
      ? 'empty'
      : chains.every(chain => chain.status === 'ready')
        ? 'ready'
        : chains.every(chain => chain.status === 'loading')
          ? 'loading'
          : chains.every(chain => chain.status === 'error')
            ? 'error'
            : 'partial'
  return Object.freeze({
    ...model,
    status,
    assets: Object.freeze([...projected.values()]),
    chains: Object.freeze(chains)
  })
}

export interface ShieldProviderGroup {
  readonly id: ShieldProvider
  readonly entries: readonly Readonly<{
    asset: PortfolioAssetView
    chain: PortfolioChainView
  }>[]
  readonly fiat: string | null
}

export function buildShieldProviderGroups(
  model: PortfolioReadModel,
  prices: AssetPriceReadModel | null
): readonly ShieldProviderGroup[] {
  return (['near-confidential', 'zcash-shield'] as const).flatMap(id => {
    const nearEnabled = readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
    const chains = model.chains.filter(chain =>
      id === 'near-confidential'
        ? chain.chain.network.kind === 'mainnet' &&
          (chain.chain.family === 'evm' ||
            (nearEnabled &&
              chain.chain.family === 'near' &&
              chain.chain.capabilities.transaction.status === 'available'))
        : chain.chain.family === 'zcash'
    )
    if (chains.length === 0) return []
    const candidates = chains.flatMap(chain =>
      chain.assets.flatMap(asset =>
        getAssetShieldProvider(asset) === id ? [{ asset, chain }] : []
      )
    )
    const nearBalanceKnown =
      id !== 'near-confidential' ||
      candidates.some(entry => entry.asset.balance.confidentialRaw !== undefined)
    const unknown =
      candidates.length === 0 ||
      !nearBalanceKnown ||
      chains.some(chain => chain.status === 'error') ||
      candidates.some(entry => getAssetDomainRaw(entry.asset, 'shield') === null)
    const projectedEntries = candidates.flatMap(entry => {
      const raw = getAssetDomainRaw(entry.asset, 'shield')
      return raw === null ? [] : [{ ...entry, asset: projectDisplayAsset(entry.asset, raw) }]
    })
    const heldEntries = projectedEntries.filter(entry => BigInt(entry.asset.balance.totalRaw) > 0n)
    const entries =
      heldEntries.length > 0 ? heldEntries : unknown ? [] : projectedEntries.slice(0, 1)
    let fiat: string | null = unknown ? null : '0'
    if (fiat !== null) {
      let total = new Big(0)
      for (const entry of projectedEntries) {
        const raw = entry.asset.balance.totalRaw
        if (BigInt(raw) === 0n) continue
        const quote = findAssetPrice(prices, entry.asset.asset.id)
        if (!quote) {
          fiat = null
          break
        }
        total = total.plus(
          new Big(formatBaseUnitDecimalAmount(raw, entry.asset.metadata.decimals)).times(
            quote.priceUsd
          )
        )
      }
      if (fiat !== null) fiat = total.toFixed()
    }
    return [Object.freeze({ id, entries: Object.freeze(entries), fiat })]
  })
}

export function summarizeKnownShieldFiat(
  near: NearConfidentialSummary | null,
  assetShieldUsd: string | null | undefined
): Readonly<{ usd: string | null; partial: boolean }> {
  const partial =
    near?.fiat === null ||
    assetShieldUsd === null ||
    near?.entries.some(entry => entry.fiat !== null && entry.priceFreshness !== 'fresh') === true
  const knownNearUsd =
    near?.entries.reduce(
      (sum, entry) => (entry.fiat === null ? sum : sum.plus(entry.fiat)),
      new Big(0)
    ) ?? new Big(0)
  const knownUsd = knownNearUsd.plus(assetShieldUsd ?? '0')
  return Object.freeze({
    usd: partial && knownUsd.eq(0) ? null : knownUsd.toFixed(),
    partial
  })
}

interface AssetDomainFiatSummary {
  readonly publicUsd: string | null
  readonly publicUsdPartial: boolean
  readonly shieldUsd: string | null
  readonly shieldUsdPartial: boolean
  readonly privateUsd: string | null
  readonly privateUsdPartial: boolean
}

export function summarizeAssetDomainsUsd(
  model: PortfolioReadModel,
  prices: AssetPriceReadModel | null
): AssetDomainFiatSummary {
  const independentConfidential = portfolioUsesIndependentConfidentialValuation(model)
  const sums = { public: new Big(0), shield: new Big(0), private: new Big(0) }
  const unknown = { public: false, shield: false, private: false }
  const stale = { public: false, shield: false, private: false }
  const knownHolding = { public: false, shield: false, private: false }
  for (const asset of model.assets) {
    const embeddedConfidential = embeddedConfidentialRaw(asset, independentConfidential)
    if (BigInt(asset.balance.totalRaw) - embeddedConfidential === 0n) continue
    const quote = findAssetPrice(prices, asset.asset.id)
    for (const domain of ['public', 'shield', 'private'] as const) {
      if (independentConfidential && domain === 'shield' && embeddedConfidential > 0n) continue
      const raw = getAssetDomainRaw(asset, domain)
      if (raw === null) {
        unknown[domain] = true
        continue
      }
      if (BigInt(raw) === 0n) continue
      if (!quote) {
        unknown[domain] = true
        continue
      }
      knownHolding[domain] = true
      if (quote.freshness === 'stale') stale[domain] = true
      sums[domain] = sums[domain].plus(
        new Big(formatBaseUnitDecimalAmount(raw, asset.metadata.decimals)).times(quote.priceUsd)
      )
    }
  }
  const confidential = independentConfidential
    ? summarizeNearConfidentialHoldings(model, prices)
    : null
  const shield = summarizeKnownShieldFiat(
    confidential,
    unknown.shield && !knownHolding.shield ? null : sums.shield.toFixed()
  )
  return Object.freeze({
    publicUsd: unknown.public && !knownHolding.public ? null : sums.public.toFixed(),
    publicUsdPartial: unknown.public || stale.public,
    shieldUsd: shield.usd,
    shieldUsdPartial: shield.partial || unknown.shield || stale.shield,
    privateUsd: unknown.private && !knownHolding.private ? null : sums.private.toFixed(),
    privateUsdPartial: unknown.private || stale.private
  })
}
