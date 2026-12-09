import { NormalTokenPicker } from '@/popup/components/tokens/token-picker/normal'
import { ShieldTokenPicker } from '@/popup/components/tokens/token-picker/shield'
import { TokenSelectorDialog } from '@/popup/components/tokens/token-picker/token-selector-dialog'
import type { SendAsset } from '@/popup/services/send-asset-order'
import type { SendDomainSessionState } from '../hooks/use-send-domain-session'

export function SendSourcePicker({
  sendEntryKey,
  domain,
  assets,
  onDismiss,
  onSelectPublicAsset
}: {
  readonly sendEntryKey: string
  readonly domain: SendDomainSessionState
  readonly assets: readonly SendAsset[]
  readonly onDismiss: () => void
  readonly onSelectPublicAsset: (asset: SendAsset) => void
}) {
  const sourcePicker = domain.sourcePicker
  if (!sourcePicker) return null
  return (
    <TokenSelectorDialog open onOpenChange={open => !open && onDismiss()}>
      {sourcePicker.mode === 'zcash-public' && (
        <NormalTokenPicker
          key={`${sendEntryKey}:${sourcePicker.mode}:zcash`}
          purpose="send"
          selectedKey="zcash:transparent"
          onSelect={selection => {
            if (selection.fundingSource === 'transparent') {
              domain.selectZcash('transparent')
              domain.setSourcePicker(null)
              return
            }
            const asset = assets.find(item => item.asset.asset.id === selection.assetId)
            if (!asset) return
            onSelectPublicAsset(asset)
            domain.setSourcePicker(null)
          }}
        />
      )}
      {sourcePicker.mode === 'shield' && (
        <div className="flex h-full min-h-0 flex-col pt-2">
          <ShieldTokenPicker
            key={sendEntryKey}
            purpose="send"
            selectedKey={
              domain.currentSession.shieldProvider === 'zcash-shield'
                ? 'zcash:shielded'
                : domain.nearPicker?.selectedAssetId
            }
            onSelect={selection => {
              if (selection.zcashFundingSource) domain.selectZcash(selection.zcashFundingSource)
              else {
                domain.nearPicker?.onSelect(selection.assetId)
                domain.setDomainSession({
                  ...domain.currentSession,
                  source: 'shield',
                  shieldProvider: 'near-confidential'
                })
              }
              domain.setSourcePicker(null)
            }}
          />
        </div>
      )}
    </TokenSelectorDialog>
  )
}
