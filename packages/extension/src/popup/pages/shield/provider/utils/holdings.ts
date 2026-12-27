import Big from '@/lib/big'
import type { NearConfidentialHolding } from '@/core/portfolio/near-confidential-holdings'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import type { ShieldProviderGroup } from '@/services/shield/vault-balances'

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

export function hasGroupHoldings(group: ShieldProviderGroup | null | undefined): boolean {
  return Boolean(
    group?.entries.length && group.entries.some(entry => BigInt(entry.asset.balance.totalRaw) > 0n)
  )
}
