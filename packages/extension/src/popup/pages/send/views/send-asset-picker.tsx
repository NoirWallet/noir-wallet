import { NormalTokenPicker } from '@/popup/components/tokens/token-picker/normal'
import { TokenSelectorDialog } from '@/popup/components/tokens/token-picker/token-selector-dialog'
import type { SendAsset } from '@/popup/services/send-asset-order'
import type { FundingSource } from '@/types'

export function SendAssetPicker({
  open,
  sendEntryKey,
  publicZcash,
  selectedAssetId,
  assets,
  onDismiss,
  onSelect
}: {
  readonly open: boolean
  readonly sendEntryKey: string
  readonly publicZcash: boolean
  readonly selectedAssetId: string | undefined
  readonly assets: readonly SendAsset[]
  readonly onDismiss: () => void
  readonly onSelect: (asset: SendAsset | null, zcashSource?: FundingSource) => void
}) {
  if (!open) return null
  return (
    <TokenSelectorDialog open onOpenChange={next => !next && onDismiss()}>
      <NormalTokenPicker
        key={sendEntryKey}
        purpose="send"
        selectedKey={publicZcash ? 'zcash:transparent' : selectedAssetId}
        onSelect={picked => {
          if (picked.fundingSource === 'transparent') onSelect(null, 'transparent')
          else {
            const asset = assets.find(item => item.asset.asset.id === picked.assetId)
            if (asset) onSelect(asset)
          }
        }}
      />
    </TokenSelectorDialog>
  )
}
