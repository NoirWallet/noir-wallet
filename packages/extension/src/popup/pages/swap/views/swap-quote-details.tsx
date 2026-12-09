import { useState } from 'react'
import { Icon } from '@iconify/react'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { formatSymbol } from '@/lib/format'
import { formatFeeAmount, formatTokenQuantity } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import { SwapRateLine } from '../components/swap-rate-line'

export function SwapQuoteDetails({
  tokenIn,
  tokenOut,
  rate,
  isEstimatedOut,
  providerName,
  routerName,
  networkFee,
  isZecSource,
  feeIsApproximate,
  walletManagedRefundAddress
}: {
  readonly tokenIn: NearIntentsToken | null
  readonly tokenOut: NearIntentsToken | null
  readonly rate: string
  readonly isEstimatedOut: boolean
  readonly providerName?: string
  readonly routerName?: string
  readonly networkFee?: string
  readonly isZecSource: boolean
  readonly feeIsApproximate?: boolean
  readonly walletManagedRefundAddress?: string
}) {
  const [showRefundAddress, setShowRefundAddress] = useState(false)

  return (
    <div className="mt-3 space-y-2 rounded-lg border border-white/15 px-2.5 py-2.5 text-xs font-medium leading-4">
      {providerName && (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="text-muted">Provider</span>
          <RouteProviderLabel router={providerName} routerName={routerName} />
        </div>
      )}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="shrink-0 text-muted">Rate</span>
        <SwapRateLine
          presentation="quote"
          baseSymbol={formatSymbol(tokenIn?.symbol) || '—'}
          quoteSymbol={formatSwapReceiveSymbol(tokenOut) || '—'}
          rate={formatTokenQuantity(rate)}
          approximate={isEstimatedOut}
          title={`1 ${formatSymbol(tokenIn?.symbol)} = ${rate} ${formatSwapReceiveSymbol(tokenOut)}`}
        />
      </div>
      {networkFee && isZecSource && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">Network fee</span>
          <span>
            {feeIsApproximate ? '≈ ' : ''}
            {formatFeeAmount(networkFee)} ZEC
          </span>
        </div>
      )}
      {walletManagedRefundAddress && (
        <div>
          <button
            type="button"
            onClick={() => setShowRefundAddress(value => !value)}
            aria-expanded={showRefundAddress}
            className="flex w-full items-center justify-between text-muted hover:text-foreground"
          >
            <span>Refund address</span>
            <Icon
              icon="lucide:chevron-down"
              width={12}
              height={12}
              className={cn('transition-transform', showRefundAddress && 'rotate-180')}
            />
          </button>
          {showRefundAddress && (
            <p
              className="mt-1 break-all font-mono text-xs font-normal"
              title={walletManagedRefundAddress}
            >
              {walletManagedRefundAddress}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
