import type { PortfolioAssetView } from '@/core/portfolio'
import { selectDomainBalanceRaw } from '@/core/portfolio/domain-balance-policy'

export function shieldSpendableRaw(asset: PortfolioAssetView, nativeZec: boolean): string | null {
  const publicRaw = selectDomainBalanceRaw(asset, 'public')
  const spendable = nativeZec ? asset.balance.shieldableRaw : asset.balance.availableRaw
  if (publicRaw == null || spendable == null) return null
  return BigInt(spendable) < BigInt(publicRaw) ? spendable : publicRaw
}
