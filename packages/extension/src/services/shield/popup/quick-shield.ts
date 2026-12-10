import Big from 'big.js'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import type { ChainDefinition } from '@/core/chains/registry'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { AssetPriceReadModel } from '@/core/prices'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { KeySource, Network } from '@/types'
import { getAssetDomainRaw, type ShieldProvider } from '@/popup/services/asset-domains'
import { getQuickShieldAssets as selectQuickShieldAssets } from '@/services/shield'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { calculateTokenFiatValue } from '@/popup/services/token-balance-format'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'

export interface QuickShieldAsset {
  readonly asset: PortfolioAssetView
  readonly chain: ChainDefinition
  readonly availableRaw: string
  readonly providers: readonly [ShieldProvider, ...ShieldProvider[]]
  readonly priceUsd: string | null
}
export function quickShieldSpendableRaw(
  asset: PortfolioAssetView,
  nativeZec = false
): string | null {
  const publicRaw = getAssetDomainRaw(asset, 'public')
  const spendable = nativeZec ? asset.balance.shieldableRaw : asset.balance.availableRaw
  if (publicRaw == null || spendable == null) return null
  return BigInt(spendable) < BigInt(publicRaw) ? spendable : publicRaw
}

export function getQuickShieldAssets({
  model,
  account,
  network,
  catalog,
  prices,
  enabledFlags,
  nearMessageKey
}: {
  readonly model: PortfolioReadModel
  readonly account: AccountNetworksView
  readonly network: Network
  readonly catalog: readonly NearIntentsToken[]
  readonly prices: AssetPriceReadModel | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly nearMessageKey?: NearMessageKeyFacts | null
}): QuickShieldAsset[] {
  const { walletSource } = account
  return selectQuickShieldAssets({
    model,
    catalog,
    prices,
    enabledFlags,
    ctx: {
      network,
      account,
      keySource:
        walletSource.kind === 'hardware' ? (walletSource.hardware.vendor as KeySource) : undefined,
      enabledFlags,
      nearMessageKey
    }
  })
}

export function getQuickShieldTotalUsd(assets: readonly QuickShieldAsset[]): string | null {
  let total: Big | null = null
  for (const { asset, availableRaw, priceUsd } of assets) {
    if (priceUsd === null) continue
    const amount = formatBaseUnitDecimalAmount(availableRaw, asset.metadata.decimals)
    const valueUsd = calculateTokenFiatValue(amount, priceUsd)
    if (valueUsd === null) continue
    total = total === null ? new Big(valueUsd) : total.plus(valueUsd)
  }
  return total?.toFixed() ?? null
}
