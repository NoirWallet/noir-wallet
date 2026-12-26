import Big from '@/lib/big'
import type {
  NearConfidentialHolding,
  NearConfidentialSummary
} from '@/core/portfolio/near-confidential-holdings'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import type { ShieldProvider, ShieldProviderGroup } from '@/services/portfolio/asset-domains'

export function matchManagedNearAsset(
  managedAssets: readonly IntentsManagedAsset[],
  entry: NearConfidentialHolding
): IntentsManagedAsset | undefined {
  return managedAssets.find(
    asset =>
      asset.protocolAssetId === entry.asset.protocolAssetId &&
      (!entry.asset.assetId || asset.assetId === entry.asset.assetId)
  )
}

export function hasNearHoldings(entries: readonly NearConfidentialHolding[]): boolean {
  return entries.some(entry => !Big(entry.asset.availableRaw).eq(0))
}

export function hasZcashHoldings(group: ShieldProviderGroup | null | undefined): boolean {
  return Boolean(
    group?.entries.length && group.entries.some(entry => BigInt(entry.asset.balance.totalRaw) > 0n)
  )
}

export function resolveProviderFiat(
  provider: ShieldProvider | null,
  near: NearConfidentialSummary,
  group: ShieldProviderGroup | null | undefined
): string | null | undefined {
  return provider === 'near-confidential' ? near.fiat : group?.fiat
}

export function resolveProviderLoading(input: {
  readonly provider: ShieldProvider | null
  readonly nearStatus: NearConfidentialSummary['status']
  readonly status: string
  readonly loadingShieldBalances: boolean
  readonly pricesLoading: boolean
}): boolean {
  return input.provider === 'near-confidential'
    ? input.nearStatus !== 'ready' && (input.status === 'loading' || input.loadingShieldBalances)
    : input.status === 'loading' || input.pricesLoading
}
