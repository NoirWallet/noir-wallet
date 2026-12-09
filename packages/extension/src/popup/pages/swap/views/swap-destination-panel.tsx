import { useId } from 'react'
import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'
import { SwapAssetCard, type SwapAssetTo } from './swap-asset-card'

export interface SwapDestinationPanelProps extends SwapAssetTo {
  canSwitchAssets: boolean
  reverseUnavailableReason?: string | null
  switchingTokens?: boolean
  hideSwitchAssets?: boolean
  onSwitchAssets: () => void
}

export function SwapDestinationPanel({
  canSwitchAssets,
  reverseUnavailableReason,
  switchingTokens = false,
  hideSwitchAssets = false,
  onSwitchAssets,
  ...cardProps
}: SwapDestinationPanelProps) {
  const reverseReasonId = useId()
  return (
    <div className="relative border-t border-white/10 pt-2">
      {!hideSwitchAssets && (
        <span
          tabIndex={reverseUnavailableReason ? 0 : undefined}
          aria-label={reverseUnavailableReason ?? undefined}
          aria-describedby={reverseUnavailableReason ? reverseReasonId : undefined}
          title={
            reverseUnavailableReason ?? (switchingTokens ? 'Switching assets' : 'Switch assets')
          }
          className="group absolute -top-3.5 left-1/2 z-10 -translate-x-1/2"
        >
          <Button
            type="button"
            onClick={onSwitchAssets}
            disabled={!canSwitchAssets}
            aria-label="Switch assets"
            aria-busy={switchingTokens}
            title={
              reverseUnavailableReason ?? (switchingTokens ? 'Switching assets' : 'Switch assets')
            }
            className="size-7 rounded-md bg-[#373741] p-0 text-foreground hover:bg-popover disabled:opacity-40"
            variant="secondary"
          >
            <Icon
              icon={switchingTokens ? 'lucide:loader-circle' : 'lucide:arrow-down-up'}
              className={switchingTokens ? 'animate-spin' : undefined}
              width={16}
              height={16}
            />
          </Button>
          {reverseUnavailableReason && (
            <span
              id={reverseReasonId}
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 w-48 -translate-x-1/2 rounded bg-popover p-2 text-center text-xs text-foreground opacity-0 shadow-md group-hover:opacity-100 group-focus:opacity-100"
            >
              {reverseUnavailableReason}
            </span>
          )}
        </span>
      )}
      <SwapAssetCard {...cardProps} direction="To" isReadOnly />
    </div>
  )
}
