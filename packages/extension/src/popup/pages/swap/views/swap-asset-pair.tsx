import { SwapAssetCard, type SwapAssetFrom, type SwapAssetTo } from './swap-asset-card'
import { SwapDestinationPanel } from './swap-destination-panel'

export type { SwapAssetFrom, SwapAssetSide, SwapAssetTo } from './swap-asset-card'

export interface SwapAssetPairProps {
  from: SwapAssetFrom
  to: SwapAssetTo
  canSwitchAssets: boolean
  reverseUnavailableReason?: string | null
  switchingTokens?: boolean
  hideSwitchAssets?: boolean
  onSwitchAssets: () => void
}

export function SwapAssetPair({
  from,
  to,
  canSwitchAssets,
  reverseUnavailableReason,
  switchingTokens = false,
  hideSwitchAssets = false,
  onSwitchAssets
}: SwapAssetPairProps) {
  return (
    <div className="relative">
      <SwapAssetCard direction="From" {...from} />
      <SwapDestinationPanel
        canSwitchAssets={canSwitchAssets}
        reverseUnavailableReason={reverseUnavailableReason}
        switchingTokens={switchingTokens}
        hideSwitchAssets={hideSwitchAssets}
        onSwitchAssets={onSwitchAssets}
        {...to}
      />
    </div>
  )
}
