import {
  isEvmNativeQuoteAddress,
  parseRheaSwapQuoteRequest,
  readRheaSwapRouterName,
  type PrivateQuotePurpose,
  type RheaSwapQuoteView,
  type RheaSwapReviewView
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap/rhea-swap-quote-validity'
import type {
  Quote,
  QuoteRequest,
  SwapBuildDataRaw,
  SwapBuildRequestRaw,
  SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import { normalizeBuild, type SwapBuild } from './providers/crosschain-dex/build'
import {
  toRheaSwapExecutionView,
  toRheaSwapProtocolRequest
} from './providers/crosschain-dex/adapter'
import { normalizeQuote } from './providers/crosschain-dex/quote'

export interface RheaSwapQuoteSession {
  readonly schemaVersion: 1
  readonly quoteHandle: string
  readonly request: QuoteRequest
  readonly privateSwapScope?: Readonly<{
    walletId: string
    accountId: string
    zcashFundingSource?: 'transparent' | 'shielded'
    purpose?: PrivateQuotePurpose
  }>
  readonly quoteRaw: SwapQuoteDataRaw
  readonly receivedAt: number
  readonly expiresAt: number | null
  readonly build?: Readonly<{
    executionId: string
    request: SwapBuildRequestRaw
    raw: SwapBuildDataRaw
  }>
}

export function createRheaSwapSessionRequest(
  value: unknown,
  privateSwapScope: RheaSwapQuoteSession['privateSwapScope']
): QuoteRequest {
  const request = toRheaSwapProtocolRequest(
    parseRheaSwapQuoteRequest(value),
    privateSwapScope?.purpose
  )
  if (request.fromChain === 'zcash' && privateSwapScope) {
    const expectedFundingSource = request.sender.startsWith('u1') ? 'shielded' : 'transparent'
    if (
      (privateSwapScope.purpose === 'wallet-swap' &&
        (privateSwapScope.zcashFundingSource !== undefined ||
          expectedFundingSource === 'shielded') &&
        privateSwapScope.zcashFundingSource !== expectedFundingSource) ||
      (privateSwapScope.purpose === 'private-swap' &&
        (expectedFundingSource !== 'shielded' ||
          privateSwapScope.zcashFundingSource !== 'shielded'))
    ) {
      throw new Error('Swap funding source does not match the quoted Zcash account.')
    }
  }
  return request
}

export function readRheaSwapSessionQuote(record: RheaSwapQuoteSession, now: () => number): Quote {
  const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
  assertQuoteFresh(record, quote, now())
  return quote
}

export function selectRheaSwapSessionRoute(
  record: RheaSwapQuoteSession,
  routeIndex: number,
  now: () => number,
  createQuoteHandle: () => string
): { record: RheaSwapQuoteSession; quote: Quote } {
  if (
    record.privateSwapScope?.purpose !== 'wallet-swap' &&
    record.privateSwapScope?.purpose !== 'private-swap'
  ) {
    throw new Error('RHEA Swap route selection is unavailable')
  }
  const original = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
  assertQuoteFresh(record, original, now())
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
  assertRheaSwapQuoteMatchesRequest(quote, record.request)
  const expiresAt = Math.min(
    record.expiresAt ?? Number.MAX_SAFE_INTEGER,
    quote.expiresAt ?? Number.MAX_SAFE_INTEGER
  )
  const selectedRecord: RheaSwapQuoteSession = Object.freeze({
    schemaVersion: 1,
    quoteHandle: createQuoteHandle(),
    request: record.request,
    privateSwapScope: record.privateSwapScope,
    quoteRaw,
    receivedAt: record.receivedAt,
    expiresAt: expiresAt === Number.MAX_SAFE_INTEGER ? null : expiresAt
  })
  assertQuoteFresh(selectedRecord, quote, now())
  return { record: selectedRecord, quote }
}

export function readRheaSwapPreparedBuild(
  record: RheaSwapQuoteSession,
  now: () => number,
  allowExpired = false
): SwapBuild {
  if (!record.build) throw new Error('RHEA Swap has not been prepared')
  const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
  if (!allowExpired) assertQuoteFresh(record, quote, now())
  const build = normalizeBuild(record.build.raw, record.build.executionId, record.build.request)
  assertRheaSwapBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
  return build
}

export function toRheaSwapReviewView(
  record: RheaSwapQuoteSession,
  quote: Quote,
  build: SwapBuild
): RheaSwapReviewView {
  const rawTimeEstimate = build.deposit?.timeEstimate
  const timeEstimateSeconds =
    typeof rawTimeEstimate === 'string' ? Number(rawTimeEstimate) : rawTimeEstimate
  return Object.freeze({
    ...toRheaSwapQuoteView(record, quote),
    estimatedOut: build.estimatedOut,
    minAmountOut: build.minAmountOut,
    router: build.router,
    executionId: build.executionId,
    ...(record.request.confidentiality === 'basic' &&
    typeof timeEstimateSeconds === 'number' &&
    Number.isFinite(timeEstimateSeconds) &&
    timeEstimateSeconds > 0
      ? { timeEstimateSeconds }
      : {}),
    isCrossChain: build.isCrossChain,
    fromChain: build.fromChain,
    toChain: build.toChain,
    tokenIn: build.tokenIn,
    tokenOut: build.tokenOut,
    amountIn: build.amountIn,
    execution: toRheaSwapExecutionView(build)
  })
}

function sameQuoteAssetAddress(
  left: string,
  right: string,
  chain: string,
  isNative: boolean
): boolean {
  if (left === right) return true
  if (!/^[1-9]\d*$/.test(chain)) return false
  const evmAddress = /^0x[0-9a-fA-F]{40}$/
  if (
    evmAddress.test(left) &&
    evmAddress.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  ) {
    return true
  }
  if (!isNative) return false
  return isEvmNativeQuoteAddress(chain, left) && isEvmNativeQuoteAddress(chain, right)
}

function assertQuoteFresh(record: RheaSwapQuoteSession, quote: Quote, now: number): void {
  if (
    !isRheaSwapQuoteFresh(
      { receivedAt: record.receivedAt, expiresAt: record.expiresAt ?? quote.expiresAt ?? null },
      now
    )
  ) {
    throw new Error('RHEA Swap quote expired')
  }
}

export function assertRheaSwapQuoteMatchesRequest(quote: Quote, request: QuoteRequest): void {
  if (BigInt(quote.estimatedOut) <= 0n || BigInt(quote.minAmountOut) <= 0n) {
    throw new Error('Amount is below the minimum for this Swap route')
  }
  if (
    quote.fromChain !== request.fromChain ||
    quote.toChain !== request.toChain ||
    quote.tokenIn.address !== request.tokenIn.address ||
    quote.tokenOut.address !== request.tokenOut.address ||
    quote.amountIn !== request.amountIn ||
    quote.buildContext.request.sender !== request.sender ||
    quote.buildContext.request.recipient !== request.recipient ||
    quote.buildContext.request.confidentiality !== request.confidentiality
  ) {
    throw new Error('RHEA Swap quote does not match its request')
  }
  if (
    request.confidentiality === 'basic' &&
    !quote.route.router.toLowerCase().includes('nearintents')
  ) {
    throw new Error('RHEA Swap confidential quote did not use the Near Intents route')
  }
}

export function assertRheaSwapBuildMatchesQuote(
  build: SwapBuild,
  quote: Quote,
  purpose?: PrivateQuotePurpose
): void {
  const mismatches = [
    ['isCrossChain', purpose === 'private-cross-chain-withdraw' && !build.isCrossChain],
    [
      'execution kind',
      purpose === 'private-cross-chain-withdraw' && build.execution.kind !== 'evm-transaction'
    ],
    ['fromChain', build.fromChain !== quote.fromChain],
    ['toChain', build.toChain !== quote.toChain],
    [
      'tokenIn.address',
      !sameQuoteAssetAddress(
        build.tokenIn.address,
        quote.tokenIn.address,
        quote.fromChain,
        quote.tokenIn.isNative === true
      )
    ],
    [
      'tokenOut.address',
      !sameQuoteAssetAddress(
        build.tokenOut.address,
        quote.tokenOut.address,
        quote.toChain,
        quote.tokenOut.isNative === true
      )
    ],
    [
      'tokenIn.decimals',
      quote.tokenIn.decimals !== undefined && build.tokenIn.decimals !== quote.tokenIn.decimals
    ],
    [
      'tokenOut.decimals',
      quote.tokenOut.decimals !== undefined && build.tokenOut.decimals !== quote.tokenOut.decimals
    ],
    ['amountIn', build.amountIn !== quote.amountIn],
    ['requested fromChain', build.request?.fromChain !== quote.buildContext.request.fromChain],
    ['requested toChain', build.request?.toChain !== quote.buildContext.request.toChain],
    ['requested tokenIn', build.request?.tokenIn !== quote.buildContext.request.tokenIn],
    ['requested tokenOut', build.request?.tokenOut !== quote.buildContext.request.tokenOut],
    ['requested amountIn', build.request?.amountIn !== quote.buildContext.request.amountIn],
    ['requested router', build.request?.router !== quote.route.router],
    [
      'requested bridge provider',
      build.request?.enableDestinationSwap === false &&
        build.request.bridgeProvider !== quote.buildContext.bridgeProvider
    ],
    ['requested expectedOut', build.request?.expectedOut !== quote.estimatedOut],
    ['requested minAmountOut', build.request?.minAmountOut !== quote.minAmountOut],
    ['sender', build.request?.sender !== quote.buildContext.request.sender],
    ['recipient', build.request?.recipient !== quote.buildContext.request.recipient],
    [
      'confidentiality',
      build.request?.confidentiality !== quote.buildContext.request.confidentiality
    ],
    [
      'confidentiality route',
      quote.buildContext.request.confidentiality === 'basic' &&
        !build.router.toLowerCase().includes('nearintents')
    ],
    [
      'output',
      BigInt(build.estimatedOut) <= 0n ||
        BigInt(build.minAmountOut) <= 0n ||
        BigInt(build.minAmountOut) > BigInt(build.estimatedOut)
    ]
  ] as const
  for (const [field, mismatch] of mismatches) {
    if (mismatch) throw new Error(`RHEA Swap build does not match its quote (${field})`)
  }
}

export function toRheaSwapQuoteView(record: RheaSwapQuoteSession, quote: Quote): RheaSwapQuoteView {
  if (!record.request.recipient) throw new Error('RHEA Swap quote is missing its recipient')
  const bps = record.request.confidentiality === 'basic' ? quote.route.raw.appFeeBps : undefined
  return Object.freeze({
    quoteHandle: record.quoteHandle,
    recipient: record.request.recipient,
    estimatedOut: quote.estimatedOut,
    minAmountOut: quote.minAmountOut,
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
