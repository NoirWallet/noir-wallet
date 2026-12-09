import type { ReactNode } from 'react'
import { formatSymbol } from '@/lib/format'
import { formatTokenQuantity } from '@/lib/number-format'
import { SwapProviderRouteRow } from '../components/swap-provider-route-row'

export function SwapProviderCard({
  slippage,
  providerName,
  routerName,
  outputAmount,
  outputSymbol,
  isBestPrice = false,
  action,
  details
}: {
  readonly slippage: number
  readonly providerName: string
  readonly routerName?: string
  readonly outputAmount: string
  readonly outputSymbol: string
  readonly isBestPrice?: boolean
  readonly action?: ReactNode
  readonly details?: ReactNode
}) {
  return (
    <div className="mt-2 rounded-lg border border-white/15 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2 py-1">
        <span className="text-muted">Slippage</span>
        <span>{slippage}%</span>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 py-1">
        <span className="text-muted">Provider</span>
        {action}
      </div>
      <div className="mt-1.5 rounded-md bg-white/5 px-2.5 py-2">
        <SwapProviderRouteRow
          router={providerName}
          routerName={routerName}
          size={24}
          labelClassName="font-medium"
          isBestPrice={isBestPrice}
          amount={formatTokenQuantity(outputAmount)}
          symbol={formatSymbol(outputSymbol)}
          amountTitle={`${outputAmount} ${formatSymbol(outputSymbol)}`}
          amountClassName="ml-auto min-w-0 truncate text-right font-medium"
        />
        {details}
      </div>
    </div>
  )
}
