import { fetchWithTimeout } from '@/lib/fetch-utils'

// Jupiter's public swap API quotes and builds Solana swaps for task legs. The wallet still decodes,
// simulates and checks every transaction it returns before a leg key signs it.

export const JUPITER_SWAP_API_URL = 'https://lite-api.jup.ag/swap/v1'
// Swap routes name native SOL by the wrapped SOL mint.
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112'
// Keeps routes small enough to fit one legacy-size transaction with lookup tables.
const MAX_ROUTE_ACCOUNTS = 24
// The most a leg pays to land one swap faster, on top of the base fee.
export const JUPITER_MAX_PRIORITY_FEE_LAMPORTS = 100_000
const QUOTE_LIFETIME_MS = 60_000
const MAX_QUOTES = 64

export interface JupiterSwapQuote {
  readonly quoteHandle: string
  readonly inputMint: string
  readonly outputMint: string
  readonly inAmount: string
  readonly outAmount: string
  readonly minAmountOut: string
  readonly priceImpactPct: string
  readonly router: string
}

export interface JupiterSwapClient {
  quote(
    input: Readonly<{
      sender: string
      // null is native SOL.
      inputMint: string | null
      outputMint: string | null
      amountIn: string
      slippageBps: number
    }>
  ): Promise<JupiterSwapQuote>
  buildTransaction(quoteHandle: string): Promise<string>
}

interface StoredQuote {
  readonly sender: string
  readonly response: Record<string, unknown>
  readonly expiresAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,30})$/.test(value)) {
    throw new Error(`Jupiter returned an invalid ${label}`)
  }
  return value
}

async function readJson(response: Response, operation: string): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok || !isRecord(body)) {
    const message = isRecord(body) && typeof body.error === 'string' ? `: ${body.error}` : ''
    throw new Error(`Jupiter ${operation} failed${message || ` with HTTP ${response.status}`}`)
  }
  return body
}

export function createJupiterSwapClient(
  options: Readonly<{
    baseUrl?: string
    fetchImpl?: typeof fetch
    now?: () => number
    createId?: () => string
  }> = {}
): JupiterSwapClient {
  const baseUrl = options.baseUrl ?? JUPITER_SWAP_API_URL
  // Bounded time and size, like every other wallet request.
  const fetchImpl =
    options.fetchImpl ??
    ((input, init) => fetchWithTimeout(input, { ...init, acceptHttpErrors: true }))
  const now = options.now ?? Date.now
  const createId = options.createId ?? (() => crypto.randomUUID())
  const quotes = new Map<string, StoredQuote>()

  const prune = () => {
    const at = now()
    for (const [handle, quote] of quotes) if (quote.expiresAt <= at) quotes.delete(handle)
    while (quotes.size >= MAX_QUOTES) quotes.delete(quotes.keys().next().value!)
  }

  return {
    async quote(input) {
      const inputMint = input.inputMint ?? WRAPPED_SOL_MINT
      const outputMint = input.outputMint ?? WRAPPED_SOL_MINT
      if (inputMint === outputMint) throw new Error('A swap needs two different tokens')
      if (!/^[1-9][0-9]{0,30}$/.test(input.amountIn)) throw new Error('Swap amount is invalid')
      const query = new URLSearchParams({
        inputMint,
        outputMint,
        amount: input.amountIn,
        slippageBps: String(input.slippageBps),
        maxAccounts: String(MAX_ROUTE_ACCOUNTS),
        restrictIntermediateTokens: 'true'
      })
      const body = await readJson(await fetchImpl(`${baseUrl}/quote?${query}`), 'quote')
      if (
        body.inputMint !== inputMint ||
        body.outputMint !== outputMint ||
        body.swapMode !== 'ExactIn' ||
        body.inAmount !== input.amountIn ||
        body.slippageBps !== input.slippageBps
      ) {
        throw new Error('Jupiter quote does not match the request')
      }
      const outAmount = readAmount(body.outAmount, 'output amount')
      const minAmountOut = readAmount(body.otherAmountThreshold, 'minimum output')
      if (BigInt(minAmountOut) > BigInt(outAmount) || BigInt(minAmountOut) === 0n) {
        throw new Error('Jupiter quote has no usable minimum output')
      }
      const routePlan = Array.isArray(body.routePlan) ? body.routePlan : []
      const labels = routePlan.flatMap(step =>
        isRecord(step) && isRecord(step.swapInfo) && typeof step.swapInfo.label === 'string'
          ? [step.swapInfo.label]
          : []
      )
      prune()
      const quoteHandle = `jupiter:${createId()}`
      quotes.set(quoteHandle, {
        sender: input.sender,
        response: body,
        expiresAt: now() + QUOTE_LIFETIME_MS
      })
      return Object.freeze({
        quoteHandle,
        inputMint,
        outputMint,
        inAmount: input.amountIn,
        outAmount,
        minAmountOut,
        priceImpactPct: typeof body.priceImpactPct === 'string' ? body.priceImpactPct : '0',
        router: labels.length > 0 ? `Jupiter · ${[...new Set(labels)].join(' → ')}` : 'Jupiter'
      })
    },

    async buildTransaction(quoteHandle) {
      const quote = quotes.get(quoteHandle)
      quotes.delete(quoteHandle)
      if (!quote || quote.expiresAt <= now()) throw new Error('Swap quote expired; quote again')
      const body = await readJson(
        await fetchImpl(`${baseUrl}/swap`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            quoteResponse: quote.response,
            userPublicKey: quote.sender,
            wrapAndUnwrapSol: true,
            dynamicComputeUnitLimit: true,
            prioritizationFeeLamports: {
              priorityLevelWithMaxLamports: {
                maxLamports: JUPITER_MAX_PRIORITY_FEE_LAMPORTS,
                priorityLevel: 'medium'
              }
            }
          })
        }),
        'swap build'
      )
      if (typeof body.swapTransaction !== 'string' || body.swapTransaction.length === 0) {
        throw new Error('Jupiter returned no swap transaction')
      }
      return body.swapTransaction
    }
  }
}
