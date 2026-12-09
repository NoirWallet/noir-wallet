import type { ComponentProps } from 'react'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import { BestPriceBadge } from './best-price-badge'

type RouteProviderSize = NonNullable<ComponentProps<typeof RouteProviderLabel>['size']>

export function SwapProviderRouteRow({
  router,
  routerName,
  size,
  labelClassName,
  amount,
  symbol,
  amountTitle,
  amountClassName,
  isBestPrice = false,
  as: Element = 'div'
}: {
  readonly router: string
  readonly routerName?: string
  readonly size: RouteProviderSize
  readonly labelClassName: string
  readonly amount: string
  readonly symbol: string
  readonly amountTitle?: string
  readonly amountClassName: string
  readonly isBestPrice?: boolean
  readonly as?: 'div' | 'span'
}) {
  return (
    <Element className="flex min-w-0 items-center gap-2">
      <RouteProviderLabel
        router={router}
        routerName={routerName}
        size={size}
        className={labelClassName}
      />
      {isBestPrice && <BestPriceBadge />}
      <span className={amountClassName} title={amountTitle}>
        {amount} {symbol}
      </span>
    </Element>
  )
}
