import type { NormalTokenPickerPurpose, NormalTokenPickerSelection } from './model'
import { SendNormalPicker } from './send'
import { SwapNormalPicker, type NormalSwapPickerQuery } from './swap'

export type { NormalTokenPickerPurpose, NormalTokenPickerSelection } from './model'
export { normalSwapTokenKey } from './model'
export type { NormalSwapPickerQuery } from './swap'

export function NormalTokenPicker({
  purpose,
  selectedKey,
  excludeAssetId,
  swap,
  onSelect,
  emptyMessage = 'No tokens found'
}: {
  readonly purpose: NormalTokenPickerPurpose
  readonly selectedKey?: string
  readonly excludeAssetId?: string
  readonly swap?: NormalSwapPickerQuery
  readonly onSelect: (selection: NormalTokenPickerSelection) => void
  readonly emptyMessage?: string
}) {
  if (purpose === 'send') {
    return (
      <SendNormalPicker selectedKey={selectedKey} onSelect={onSelect} emptyMessage={emptyMessage} />
    )
  }
  return (
    <SwapNormalPicker
      selectedKey={selectedKey}
      excludeAssetId={excludeAssetId}
      swap={swap}
      onSelect={onSelect}
      emptyMessage={emptyMessage}
    />
  )
}
