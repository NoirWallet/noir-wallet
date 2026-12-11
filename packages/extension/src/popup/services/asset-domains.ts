import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount, formatFiatAmount } from '@/lib/number-format'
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
  summarizeNearConfidentialHoldings,
  type NearConfidentialSummary
} from '@/core/portfolio/near-confidential-holdings'
import {
  getAssetShieldProvider as resolveAssetShieldProvider,
  buildShieldProviderGroups as buildGroups
} from '@/popup/pages/shield/model/selection'

export type { ShieldProviderId as ShieldProvider } from '@/services/shield'

export type AssetDomain = PortfolioDomain

export function formatAssetDomainFiat(value: string | number | null, partial = false): string {
  if (value === null) return '—'
  return `${partial ? '~' : ''}${formatFiatAmount(value, { showSign: true })}`
}

export function getAssetShieldProvider(asset: PortfolioAssetView) {
  return resolveAssetShieldProvider(asset)
}

export function getAssetDomainRaw(asset: PortfolioAssetView, domain: AssetDomain): string | null {
  return selectDomainBalanceRaw(asset, domain)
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

function projectDisplayAsset(asset: PortfolioAssetView, totalRaw: string): PortfolioAssetView {
  return Object.freeze({
    ...asset,
    balance: Object.freeze({ ...asset.balance, totalRaw, pendingRaw: '0' })
  })
}

export function projectPortfolioForDomain(
  model: PortfolioReadModel,
  domain: AssetDomain,
  options: Readonly<{ evmPrivateAvailable?: boolean; evmShieldAvailable?: boolean }> = {}
): PortfolioReadModel {
  // Display-only: projected totals must never be passed to transaction preparation.
  if (domain === 'all') return model
  const projected = new Map<string, PortfolioAssetView>()
  for (const asset of model.assets) {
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
    .filter(chain => chainIncludedInDomainProjection(chain.chain.family, domain))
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

export type { ShieldProviderGroup } from '@/popup/pages/shield/model/selection'

export function buildShieldProviderGroups(
  model: PortfolioReadModel,
  prices: AssetPriceReadModel | null
) {
  return buildGroups(model, prices)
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
