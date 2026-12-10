import { SWAP_PROVIDERS } from '@/services/swap/registry'
import type {
  BestSwapQuoteResult,
  SwapQuote,
  SwapQuoteFailure,
  SwapQuoteProvider,
  SwapQuoteProviderId,
  SwapQuoteRequest
} from '@/services/swap/types'

export { createNearIntentsSwapQuoteProvider } from '../providers/near-intents/adapter'
export { createRheaSwapQuoteProvider } from './rhea'

const RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/
const PROVIDER_PRIORITY: Readonly<Record<SwapQuoteProviderId, number>> = {
  rhea: SWAP_PROVIDERS.rhea.order,
  'near-intents': SWAP_PROVIDERS['near-intents'].order
}
export const SWAP_PROVIDER_QUOTE_TIMEOUT_MS = 25_000

export class SwapQuoteUnsupportedError extends Error {
  constructor() {
    super('This swap pair is not supported.')
    this.name = 'SwapQuoteUnsupportedError'
  }
}

export function resolveSwapQuoteProviders(
  request: SwapQuoteRequest,
  providers: readonly SwapQuoteProvider[]
): readonly SwapQuoteProvider[] {
  const supported = providers.filter(provider => provider.supports(request))
  if (supported.length === 0) throw new SwapQuoteUnsupportedError()
  return supported
}

export function isSwapQuoteUsable(
  quote: SwapQuote,
  request: SwapQuoteRequest,
  now = Date.now()
): boolean {
  return (
    quote.amountIn === request.amountIn &&
    RAW_AMOUNT_PATTERN.test(quote.amountOut) &&
    RAW_AMOUNT_PATTERN.test(quote.minAmountOut) &&
    BigInt(quote.minAmountOut) <= BigInt(quote.amountOut) &&
    (quote.expiresAt === null || quote.expiresAt > now)
  )
}

function compareBigIntDescending(left: string, right: string): number {
  const difference = BigInt(right) - BigInt(left)
  return difference === 0n ? 0 : difference > 0n ? 1 : -1
}

/**
 * Orders quotes best first. Source network fees are excluded because every
 * compared provider is funded by the same source account and chain.
 */
export function compareSwapQuotes(left: SwapQuote, right: SwapQuote): number {
  return (
    compareBigIntDescending(left.amountOut, right.amountOut) ||
    compareBigIntDescending(left.minAmountOut, right.minAmountOut) ||
    (right.expiresAt ?? 0) - (left.expiresAt ?? 0) ||
    PROVIDER_PRIORITY[left.provider] - PROVIDER_PRIORITY[right.provider]
  )
}

function releaseQuietly(provider: SwapQuoteProvider, quote: SwapQuote): Promise<void> {
  return provider.release(quote).catch(() => {})
}

function quoteWithin(
  provider: SwapQuoteProvider,
  request: SwapQuoteRequest,
  signal: AbortSignal,
  timeoutMs: number
): Promise<SwapQuote> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      settled = true
      reject(new Error('Swap quote request timed out. Please try again.'))
    }, timeoutMs)
    provider.quote(request, signal).then(
      quote => {
        if (settled) {
          void releaseQuietly(provider, quote)
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(quote)
      },
      error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * Quotes every provider that supports the request and keeps only the best
 * quote session; the others are released before returning.
 */
export async function quoteBestSwap(
  request: SwapQuoteRequest,
  providers: readonly SwapQuoteProvider[],
  options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }> = {}
): Promise<BestSwapQuoteResult> {
  const supported = resolveSwapQuoteProviders(request, providers)
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const settled = await Promise.allSettled(
      supported.map(provider =>
        quoteWithin(
          provider,
          request,
          controller.signal,
          options.timeoutMs ?? SWAP_PROVIDER_QUOTE_TIMEOUT_MS
        )
      )
    )
    const candidates: Array<{ provider: SwapQuoteProvider; quote: SwapQuote }> = []
    const failures: SwapQuoteFailure[] = []
    const now = Date.now()
    for (const [index, outcome] of settled.entries()) {
      const provider = supported[index]
      if (outcome.status === 'rejected') {
        failures.push({ provider: provider.id, error: outcome.reason })
      } else if (
        outcome.value.provider !== provider.id ||
        !isSwapQuoteUsable(outcome.value, request, now)
      ) {
        void releaseQuietly(provider, outcome.value)
        failures.push({ provider: provider.id, error: new Error('Swap quote changed. Try again.') })
      } else {
        candidates.push({ provider, quote: outcome.value })
      }
    }
    if (controller.signal.aborted) {
      await Promise.all(candidates.map(entry => releaseQuietly(entry.provider, entry.quote)))
      throw controller.signal.reason ?? new Error('Swap quote was cancelled')
    }
    candidates.sort((left, right) => compareSwapQuotes(left.quote, right.quote))
    const [best, ...rest] = candidates
    if (!best) {
      failures.sort(
        (left, right) => PROVIDER_PRIORITY[left.provider] - PROVIDER_PRIORITY[right.provider]
      )
      throw failures[0]?.error ?? new Error('Swap quote is unavailable')
    }
    await Promise.all(rest.map(entry => releaseQuietly(entry.provider, entry.quote)))
    return Object.freeze({
      best: best.quote,
      candidates: Object.freeze(candidates.map(entry => entry.quote)),
      failures: Object.freeze(failures)
    })
  } finally {
    options.signal?.removeEventListener('abort', abort)
  }
}
