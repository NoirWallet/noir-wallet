export type RheaSwapQuoteMode = 'fast' | 'best-price'

export function isInternalSwapProvider(router: string): boolean {
  return /\brhea(?:\b|_|swap|finance)/i.test(router)
}

export interface RheaSwapProvider {
  readonly router: string
  readonly routerName?: string
}

export interface RheaSwapProviderView extends RheaSwapProvider {
  readonly providerSteps?: readonly [RheaSwapProvider, RheaSwapProvider]
}

export interface RheaSwapQuoteView extends RheaSwapProviderView {
  readonly quoteHandle: string
  readonly appFeeBps?: number
  readonly recipient: string
  readonly estimatedOut: string
  readonly minAmountOut: string
  /** Actual amount debited from the sender. For EXACT_OUTPUT this is larger than the requested receive amount. */
  readonly amountIn?: string
  readonly alternatives?: readonly RheaSwapRouteView[]
  readonly receivedAt: number
  readonly expiresAt: number | null
}

export interface RheaSwapRouteView extends RheaSwapProviderView {
  readonly index: number
  readonly estimatedOut: string
  readonly minAmountOut: string
}
