import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { type TokenPickerAdapter } from '@/popup/components/tokens/token-picker'
import { listBalanceTransferAssetPickerRows } from '@/popup/services/balance-transfer-asset-picker'

export type TransferAsset = { asset: PortfolioAssetView; chain: PortfolioChainView }

export type TransferPickerRow = ReturnType<typeof listBalanceTransferAssetPickerRows>[number]

export const transferAssetSearch: TokenPickerAdapter<TransferPickerRow> = {
  chainId: item => item.chain.chain.id,
  searchFields: item => ({
    symbol: item.asset.metadata.symbol,
    name: item.asset.metadata.name,
    contractAddress: item.asset.asset.namespace === 'erc20' ? item.asset.asset.reference : null,
    assetId: item.asset.asset.id,
    searchTerms: [item.chain.chain.displayName]
  })
}
