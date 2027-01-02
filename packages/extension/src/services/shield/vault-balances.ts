import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { projectDisplayAsset } from '@/services/portfolio/asset-domains'
import { registeredShieldProviders, type ShieldProvider } from './provider-registry'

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
  return registeredShieldProviders.flatMap(provider => {
    const { id } = provider
    const chains = model.chains.filter(({ chain }) => provider.matchesChain(chain))
    if (chains.length === 0) return []
    const candidates = chains.flatMap(chain =>
      chain.assets.flatMap(asset => {
        const balance = provider.readBalance(asset)
        return balance ? [{ asset, chain, balance }] : []
      })
    )
    const unknown =
      !candidates.some(entry => entry.balance.known) ||
      chains.some(chain => chain.status === 'error') ||
      candidates.some(entry => entry.balance.raw === null)
    const projectedEntries = candidates.flatMap(({ asset, chain, balance }) =>
      balance.raw === null ? [] : [{ chain, asset: projectDisplayAsset(asset, balance.raw) }]
    )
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
