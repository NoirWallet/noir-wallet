import { useMemo } from 'react'
import { useTranslation } from '@/i18n'
import { Dialog, DialogContent, DialogDescription } from '@/popup/components/ui/dialog'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { TokenPicker, type TokenSelectorNetwork } from '@/popup/components/tokens/TokenPicker'
import { TokenSelectorContent } from '@/popup/components/tokens/TokenSelectorDialog'
import type { GasStationWithdrawAsset } from '@/services/gas-station/withdraw-assets'

interface GasStationWithdrawTokenSelectorProps {
  readonly open: boolean
  readonly loading: boolean
  readonly assets: readonly GasStationWithdrawAsset[]
  readonly selectedKey: string | undefined
  readonly onOpenChange: (open: boolean) => void
  readonly onSelect: (asset: GasStationWithdrawAsset) => void
}

export function GasStationWithdrawTokenSelector({
  open,
  loading,
  assets,
  selectedKey,
  onOpenChange,
  onSelect
}: GasStationWithdrawTokenSelectorProps) {
  const { t } = useTranslation()
  const networks = useMemo(() => {
    const seen = new Map<string, TokenSelectorNetwork>()
    for (const asset of assets) {
      if (seen.has(asset.blockchain)) continue
      seen.set(asset.blockchain, {
        id: asset.blockchain,
        label: asset.chainLabel,
        iconChain: asset.iconChain
      })
    }
    return [...seen.values()]
  }, [assets])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        position="bottom"
        scroll="body"
        showCloseButton={false}
        fixedHeight
        className="gap-0 p-0"
      >
        <DialogDescription className="sr-only">
          {t('gasStation.chooseWithdrawalToken')}
        </DialogDescription>
        <TokenSelectorContent onBack={() => onOpenChange(false)}>
          <TokenPicker
            networks={networks}
            rows={assets}
            loading={loading}
            selectedKey={selectedKey}
            emptyMessage={t('gasStation.noTokensAvailable')}
            adapter={{
              chainId: asset => asset.blockchain,
              searchFields: asset => ({
                symbol: asset.symbol,
                name: asset.chainLabel,
                assetId: asset.kind === 'asset' ? asset.assetId : asset.key,
                searchTerms: [asset.symbol, asset.chainLabel, asset.blockchain]
              })
            }}
            toItem={asset => ({
              key: asset.key,
              symbol: asset.symbol,
              subtitle: asset.chainLabel,
              icon: (
                <TokenIcon
                  assetId={asset.kind === 'asset' ? asset.assetId : asset.iconAssetId}
                  token={asset.iconToken}
                  symbol={asset.symbol}
                  blockchain={asset.iconChain}
                  size={32}
                />
              ),
              ariaLabel: `${asset.symbol} on ${asset.chainLabel}`
            })}
            onSelect={asset => {
              onSelect(asset)
              onOpenChange(false)
            }}
          />
        </TokenSelectorContent>
      </DialogContent>
    </Dialog>
  )
}
