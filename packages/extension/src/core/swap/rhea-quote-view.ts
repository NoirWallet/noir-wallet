export type RheaSwapQuoteMode = 'fast' | 'best-price'

export function isInternalSwapProvider(router: string): boolean {
  return /\brhea(?:\b|_|swap|finance)/i.test(router)
}

export interface RheaSwapQuoteView {
  readonly quoteHandle: string
  readonly appFeeBps?: number
  readonly recipient: string
  readonly estimatedOut: string
  readonly minAmountOut: string
  /** Actual amount debited from the sender. For EXACT_OUTPUT this is larger than the requested receive amount. */
  readonly amountIn?: string
  readonly router: string
  readonly routerName?: string
  readonly alternatives?: readonly RheaSwapRouteView[]
  readonly receivedAt: number
  readonly expiresAt: number | null
}

export interface RheaSwapRouteView {
  readonly index: number
  readonly router: string
  readonly routerName?: string
  readonly estimatedOut: string
  readonly minAmountOut: string
}
