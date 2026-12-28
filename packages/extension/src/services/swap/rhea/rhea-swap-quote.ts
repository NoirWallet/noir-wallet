import { assertQuoteMatchesRequest, isWalletSwap } from '@/core/transactions/rhea-swap-binding'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import type { RheaSwapCatalogClient } from './rhea-swap-catalog-client'
import { RheaSwapHttpError } from '@/services/clients/crosschain-dex/error'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import {
  isRheaQuoteFundingScopeValid,
  readRheaSwapRouterName,
  toRheaSwapProtocolRequest,
  type RheaSwapQuoteScope,
  type RheaSwapQuoteView
} from './rhea-swap-model'
import {
  isOmniTrade,
  normalizeQuote,
  resolveMcaWallet,
  type Quote,
  type QuoteRequest,
  type SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import { parseRheaSwapQuoteRequest } from '@/core/swap/rhea-swap-request'

interface QuoteSnapshot {
  readonly request: QuoteRequest
  readonly quoteRaw: SwapQuoteDataRaw
  readonly receivedAt: number
  readonly expiresAt: number | null
  readonly privateSwapScope?: RheaSwapQuoteScope
}

export function noSwapRoute(stage: 'quote' | 'build'): RheaSwapHttpError {
  return new RheaSwapHttpError('ROUTE_NOT_FOUND', stage, 'No route found')
}

export async function requestRheaSwapQuote(
  client: Pick<RheaSwapCatalogClient, 'quote'>,
  value: unknown,
  signal: AbortSignal | undefined,
  privateSwapScope: RheaSwapQuoteScope | undefined,
  canSignMca: boolean,
  enableOmniTrade: boolean
): Promise<{ request: QuoteRequest; quote: Quote }> {
  const parsed = parseRheaSwapQuoteRequest(value)
  const purpose = privateSwapScope?.purpose
  if (
    parsed.swapType !== undefined &&
    purpose !== 'public-private-send' &&
    !(purpose === 'public-cross-chain-send' && parsed.swapType === 'EXACT_OUTPUT')
  ) {
    throw new Error('Swap type is unavailable for this route.')
  }
  const base = toRheaSwapProtocolRequest(parsed, purpose)
  const request: QuoteRequest =
    purpose === 'wallet-swap' && !base.confidentiality
      ? {
          ...base,
          enableOmniTrade:
            enableOmniTrade &&
            (base.fromChain === 'near' || (canSignMca && Boolean(resolveMcaWallet(base))))
        }
      : base
  if (
    !isRheaQuoteFundingScopeValid(
      request.fromChain,
      privateSwapScope?.purpose,
      privateSwapScope?.zcashFundingSource
    )
  ) {
    throw new Error('Swap funding source does not match the quoted Zcash account.')
  }
  if (
    isWalletSwap(privateSwapScope?.purpose) &&
    request.toChain === 'zcash' &&
    !isZcashPaymentAddress(request.recipient, 'mainnet')
  ) {
    throw noSwapRoute('quote')
  }
  const quote = await client.quote(request, { signal, scope: privateSwapScope })
  assertQuoteMatchesRequest(quote, request)
  return { request, quote }
}

export function selectRheaSwapQuoteRoute(
  record: QuoteSnapshot,
  routeIndex: number,
  now: () => number
) {
  if (
    record.privateSwapScope?.purpose !== 'wallet-swap' &&
    record.privateSwapScope?.purpose !== 'private-swap'
  ) {
    throw new Error('RHEA Swap route selection is unavailable')
  }
  const original = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
  assertRheaSwapQuoteFresh(record, original, now)
  const alternatives = selectableAlternatives(original)
  const selected = alternatives[routeIndex - 1]
  if (!selected) throw new Error('RHEA Swap route is unavailable')
  const quoteRaw: SwapQuoteDataRaw = {
    ...record.quoteRaw,
    bestQuote: selected.raw,
    allQuotes: [
      record.quoteRaw.bestQuote,
      ...alternatives.filter(route => route !== selected).map(route => route.raw)
    ]
  }
  const quote = normalizeQuote(record.request, quoteRaw, record.receivedAt)
  assertQuoteMatchesRequest(quote, record.request)
  const expiresAt = Math.min(
    record.expiresAt ?? Number.MAX_SAFE_INTEGER,
    quote.expiresAt ?? Number.MAX_SAFE_INTEGER
  )
  return { quote, quoteRaw, expiresAt: expiresAt === Number.MAX_SAFE_INTEGER ? null : expiresAt }
}

export async function requestOmniTradeQuote(
  client: Pick<RheaSwapCatalogClient, 'quote'>,
  request: QuoteRequest,
  scope: RheaSwapQuoteScope
): Promise<Quote> {
  const refreshed = await client.quote(request, { scope })
  assertQuoteMatchesRequest(refreshed, request)
  const selected = [refreshed.route, ...refreshed.alternatives].find(route =>
    isOmniTrade(route.router)
  )
  if (!selected) throw noSwapRoute('quote')
  const quote = normalizeQuote(
    request,
    { ...refreshed.raw, bestQuote: selected.raw, allQuotes: [] },
    refreshed.receivedAt
  )
  assertQuoteMatchesRequest(quote, request)
  return quote
}

export function assertRheaSwapQuoteFresh(
  record: QuoteSnapshot,
  quote: Quote,
  now: () => number
): void {
  if (
    !isRheaSwapQuoteFresh(
      { receivedAt: record.receivedAt, expiresAt: record.expiresAt ?? quote.expiresAt ?? null },
      now()
    )
  ) {
    throw new Error('RHEA Swap quote expired')
  }
}

export function toRheaSwapQuoteView(
  record: QuoteSnapshot & { readonly quoteHandle: string },
  quote: Quote
): RheaSwapQuoteView {
  if (!record.request.recipient) throw new Error('RHEA Swap quote is missing its recipient')
  const bps = quote.route.raw?.appFeeBps
  return Object.freeze({
    quoteHandle: record.quoteHandle,
    recipient: record.request.recipient,
    estimatedOut: quote.estimatedOut,
    minAmountOut: quote.minAmountOut,
    amountIn: quote.amountIn,
    ...(typeof bps === 'number' && Number.isSafeInteger(bps) && bps >= 0 && bps <= 10_000
      ? { appFeeBps: bps }
      : {}),
    router: quote.route.router,
    routerName: readRheaSwapRouterName(quote.route.raw?.routerName),
    alternatives: Object.freeze(
      selectableAlternatives(quote).map((route, index) =>
        Object.freeze({
          index: index + 1,
          router: route.router,
          routerName: readRheaSwapRouterName(route.raw?.routerName),
          estimatedOut: route.amountOut,
          minAmountOut: route.minAmountOut
        })
      )
    ),
    receivedAt: quote.receivedAt,
    expiresAt: record.expiresAt
  })
}

function selectableAlternatives(quote: Quote): Quote['alternatives'] {
  return quote.alternatives
    .filter(
      route =>
        route.router.length <= 128 &&
        /^(0|[1-9]\d{0,77})$/.test(route.amountOut) &&
        /^(0|[1-9]\d{0,77})$/.test(route.minAmountOut) &&
        BigInt(route.amountOut) > 0n &&
        BigInt(route.minAmountOut) > 0n &&
        (route.router !== quote.route.router ||
          route.amountOut !== quote.route.amountOut ||
          route.minAmountOut !== quote.route.minAmountOut ||
          route.bridgeProvider !== quote.route.bridgeProvider)
    )
    .slice(0, 12)
}
