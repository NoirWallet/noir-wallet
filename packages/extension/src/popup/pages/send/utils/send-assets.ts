import type { PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { isSelectableChainFamily } from '@/popup/services/chain-selection-availability'
import type { SendAsset } from '@/popup/services/send-asset-order'

export function availableUsdPrice(
  asset: PortfolioReadModel['assets'][number],
  prices: AssetPriceReadModel | null
): string | null {
  return findAssetPrice(prices, asset.asset.id)?.priceUsd ?? null
}

export function listSelectableSendAssets(
  model: PortfolioReadModel | null | undefined
): readonly SendAsset[] {
  if (!model) return []
  const chainById = new Map(model.chains.map(chain => [chain.chain.id, chain]))
  return model.assets.flatMap(asset => {
    const chain = chainById.get(asset.asset.chainId)
    return chain &&
      isSelectableChainFamily(chain.chain.family, __ENABLED_CHAIN_FEATURE_FLAGS__) &&
      (chain.chain.family === 'evm' ||
        chain.chain.family === 'bitcoin' ||
        chain.chain.family === 'solana' ||
        chain.chain.family === 'near') &&
      chain.chain.capabilities.transaction.status === 'available'
      ? [{ asset, chain }]
      : []
  })
}
