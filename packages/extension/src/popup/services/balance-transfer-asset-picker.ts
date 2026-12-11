import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { NearIntentsToken, IntentsManagedAsset } from '@/services/clients/near-intents/types'
import { getConfidentialAvailableForAsset } from '@/core/portfolio/confidential-funding-portfolio'
import { toConfidentialPortfolioBalances } from '@/services/shield/providers/near-confidential/balances'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { Network } from '@/types'
import { getTransferDomainBalanceRaw, type TransferDomain } from './private-balance-transfer'
import { resolveShieldManagedAsset } from '@/popup/pages/shield/model/transfer'
import { getPrivateCrossChainTransferAssetGroup } from '@/core/chains/cross-chain-asset-group'
import { toWalletEvmQuoteToken } from './token-address-discovery'

type BalanceTransferAsset = Readonly<{ asset: PortfolioAssetView; chain: PortfolioChainView }>
type ShieldBalance = Readonly<{ tokenId: string; available: string }>

type BalanceTransferAssetPickerRow = BalanceTransferAsset &
  Readonly<{ sourceRaw: string; valueUsd: string | null }>

export function listPrivateTransferDestinationAssets(input: {
  readonly source: BalanceTransferAsset
  readonly assets: readonly BalanceTransferAsset[]
  readonly catalogAssets?: readonly BalanceTransferAsset[]
  readonly eligibleChainIds: readonly string[]
}): readonly BalanceTransferAsset[] {
  const sourceGroup = getPrivateCrossChainTransferAssetGroup(input.source.asset.asset)
  const eligible = new Set(input.eligibleChainIds)
  if (
    !eligible.has(input.source.chain.chain.id) ||
    input.source.chain.chain.capabilities.transaction.status !== 'available' ||
    !toWalletEvmQuoteToken(input.source.asset)
  )
    return []
  const candidates = new Map([[input.source.asset.asset.id, input.source]])
  for (const item of [...input.assets, ...(input.catalogAssets ?? [])]) {
    if (!candidates.has(item.asset.asset.id)) candidates.set(item.asset.asset.id, item)
  }
  return [...candidates.values()].filter(item => {
    if (
      item.chain.chain.family !== 'evm' ||
      item.chain.chain.capabilities.transaction.status !== 'available' ||
      !eligible.has(item.chain.chain.id) ||
      item.asset.asset.chainId !== item.chain.chain.id ||
      !toWalletEvmQuoteToken(item.asset)
    )
      return false
    if (item.asset.asset.id === input.source.asset.asset.id) return true
    return (
      sourceGroup !== null &&
      item.chain.chain.id !== input.source.chain.chain.id &&
      sourceGroup === getPrivateCrossChainTransferAssetGroup(item.asset.asset) &&
      item.asset.asset.kind === input.source.asset.asset.kind
    )
  })
}

export function listBalanceTransferAssetPickerRows(input: {
  readonly assets: readonly BalanceTransferAsset[]
  readonly includeEmpty?: boolean
  readonly from: TransferDomain
  readonly network: Network
  readonly prices: AssetPriceReadModel | null
  readonly portfolio: PortfolioReadModel | null
  readonly shieldBalances: readonly ShieldBalance[] | null
  readonly managedAssets: readonly IntentsManagedAsset[]
  readonly catalogTokens: readonly NearIntentsToken[]
}): readonly BalanceTransferAssetPickerRow[] {
  const shieldBalances =
    input.from === 'shield' && input.shieldBalances
      ? toConfidentialPortfolioBalances(input.shieldBalances)
      : null
  const rows = input.assets.flatMap(item => {
    const managed =
      input.from === 'shield'
        ? resolveShieldManagedAsset(
            item.asset,
            input.managedAssets,
            input.catalogTokens,
            input.network
          )
        : null
    const sourceRaw =
      input.from === 'shield'
        ? managed && shieldBalances
          ? (getConfidentialAvailableForAsset(shieldBalances, managed.protocolAssetId) ?? '0')
          : null
        : getTransferDomainBalanceRaw(item.asset, input.from)
    if (sourceRaw === null || (!input.includeEmpty && BigInt(sourceRaw) === 0n)) return []

    const priceUsd = findAssetPrice(input.prices, item.asset.asset.id)?.priceUsd
    const valueUsd = priceUsd
      ? new Big(formatBaseUnitDecimalAmount(sourceRaw, item.asset.metadata.decimals))
          .times(priceUsd)
          .toFixed()
      : null
    return [{ ...item, sourceRaw, valueUsd }]
  })
  return rows.sort((left, right) => {
    if (left.valueUsd === null) return right.valueUsd === null ? 0 : 1
    if (right.valueUsd === null) return -1
    return new Big(right.valueUsd).cmp(left.valueUsd)
  })
}
