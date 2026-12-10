import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { RheaSwapRouteView } from '@/services/swap/providers/rhea'
import { formatBaseUnitDecimalAmount, formatTokenQuantity } from '@/lib/number-format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/popup/components/ui/dialog'
import { SwapProviderRouteRow } from '../components/swap-provider-route-row'

export function SwapProviderRoutes({
  open,
  providerName,
  routerName,
  providerIsBestPrice,
  estimatedOut,
  tokenOut,
  providerFees,
  providerAlternatives,
  providerSelectedAmountRaw,
  isQuoting,
  onOpenChange,
  onRefreshQuote,
  onSelectProviderRoute
}: {
  readonly open: boolean
  readonly providerName?: string
  readonly routerName?: string
  readonly providerIsBestPrice: boolean
  readonly estimatedOut: string
  readonly tokenOut: NearIntentsToken | null
  readonly providerFees?: ReactNode
  readonly providerAlternatives: readonly RheaSwapRouteView[]
  readonly providerSelectedAmountRaw?: string
  readonly isQuoting: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onRefreshQuote?: () => void
  readonly onSelectProviderRoute?: (index: number) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        position="bottom"
        scroll="body"
        className="gap-0 bg-popover p-0"
        showCloseButton
      >
        <DialogHeader className="shrink-0 px-5 pb-4 pt-5 text-left">
          <DialogTitle className="text-base">Provider</DialogTitle>
        </DialogHeader>
        <button
          type="button"
          onClick={() => {
            onOpenChange(false)
            onRefreshQuote?.()
          }}
          disabled={!onRefreshQuote || isQuoting}
          aria-label="Refresh providers"
          title="Refresh providers"
          className="wallet-interactive absolute right-12 top-4 flex size-8 items-center justify-center rounded-md text-muted hover:text-foreground disabled:opacity-50"
        >
          <Icon icon="lucide:refresh-cw" width={17} />
        </button>
        <div className="min-h-0 space-y-3 overflow-y-auto px-4 pb-5">
          {providerName && (
            <div className="min-h-[98px] rounded-lg border border-primary bg-white/5 px-3 py-3">
              <SwapProviderRouteRow
                router={providerName}
                routerName={routerName}
                size={28}
                labelClassName="text-sm font-medium"
                isBestPrice={providerIsBestPrice}
                amount={formatTokenQuantity(estimatedOut)}
                symbol={formatSwapReceiveSymbol(tokenOut)}
                amountTitle={`${estimatedOut} ${formatSwapReceiveSymbol(tokenOut)}`}
                amountClassName="ml-auto min-w-0 truncate text-right text-sm font-medium"
              />
              {providerFees}
            </div>
          )}
          {providerAlternatives.map(route => {
            const isBestPrice = Boolean(
              providerSelectedAmountRaw &&
              BigInt(route.estimatedOut) >= BigInt(providerSelectedAmountRaw) &&
              providerAlternatives.every(
                other => BigInt(route.estimatedOut) >= BigInt(other.estimatedOut)
              )
            )
            return (
              <button
                key={route.index}
                type="button"
                onClick={() => {
                  onOpenChange(false)
                  onSelectProviderRoute?.(route.index)
                }}
                className="wallet-interactive min-h-[98px] w-full rounded-lg border border-white/10 bg-white/5 px-3 py-3 text-left hover:border-white/30"
              >
                <SwapProviderRouteRow
                  as="span"
                  router={route.router}
                  routerName={route.routerName}
                  size={28}
                  labelClassName="text-sm font-medium"
                  isBestPrice={isBestPrice}
                  amount={
                    tokenOut
                      ? formatTokenQuantity(
                          formatBaseUnitDecimalAmount(route.estimatedOut, tokenOut.decimals)
                        )
                      : '—'
                  }
                  symbol={formatSwapReceiveSymbol(tokenOut)}
                  amountClassName="ml-auto min-w-0 truncate text-right text-sm font-medium"
                />
              </button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
