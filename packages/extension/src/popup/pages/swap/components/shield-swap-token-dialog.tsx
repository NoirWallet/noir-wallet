import type { ComponentProps } from 'react'
import { ShieldTokenPicker } from '@/popup/components/tokens/token-picker/shield'
import { TokenSelectorDialog } from '@/popup/components/tokens/token-picker/token-selector-dialog'

export function ShieldSwapTokenDialog({
  open,
  resetKey,
  onOpenChange,
  ...picker
}: {
  readonly open: boolean
  readonly resetKey: string
  readonly onOpenChange: (open: boolean) => void
} & ComponentProps<typeof ShieldTokenPicker>) {
  return (
    <TokenSelectorDialog key={resetKey} open={open} onOpenChange={onOpenChange}>
      <ShieldTokenPicker {...picker} />
    </TokenSelectorDialog>
  )
}
