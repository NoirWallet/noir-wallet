import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TokenPickerAdapter } from '@/popup/components/tokens/TokenPicker'
import { shieldTokenPickerAdapter } from '@/popup/components/tokens/ShieldTokenPicker'
import {
  shieldTransferSearchFields,
  type ShieldTokenPickerItem
} from '@/services/confidential/shield-transfer'
import type { listBalanceTransferAssetPickerRows } from '@/services/send/balance-transfer-asset-picker'

export type TransferAsset = { asset: PortfolioAssetView; chain: PortfolioChainView }

export type TransferPickerRow =
  | ReturnType<typeof listBalanceTransferAssetPickerRows>[number]
  | ShieldTokenPickerItem

export const transferAssetSearch: TokenPickerAdapter<TransferPickerRow> = {
  chainId: item => ('key' in item ? shieldTokenPickerAdapter.chainId(item) : item.chain.chain.id),
  searchFields: item =>
    'key' in item ? shieldTokenPickerAdapter.searchFields(item) : shieldTransferSearchFields(item)
}
