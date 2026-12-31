import {
  isRheaSwapQuoteFresh,
  parseRheaSwapCatalogResult,
  parseRheaSwapEvmSignatureReview,
  parseRheaSwapEvmSignaturePlan,
  parseRheaSwapEvmTransactionPlan,
  parseRheaSwapQuoteRequest,
  parseRheaSwapQuoteView,
  parseRheaSwapReviewView,
  parseRheaSwapSubmissionView,
  parseRheaSwapSignedOrderResult,
  parseRheaSwapSolanaTransactionReview,
  parseRheaSwapNearTransactionBatchReview,
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapCatalogResult,
  type RheaSwapEvmSignatureReview,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapQuoteRequest,
  type RheaSwapProviderView,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapSignedOrderResult,
  type RheaSwapSolanaTransactionReview,
  type RheaSwapNearTransactionBatchReview,
  type RheaSwapSubmissionView
} from '@/core/services/rhea-swap'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { FundingSource } from '@/types/wallet'
import {
  EVM_APPROVAL_SIMULATION_NOTICE,
  EVM_MINIMUM_RETURN_NOTICE,
  EVM_SWAP_SIMULATION_NOTICE
} from '@/core/chains/evm/runtime-contract'
import { classifyError, isRpcEndpointError, isUnmappedError } from '@/lib/errors'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { EvmWalletClientError } from './evm-wallet-client'
import { isCurrentRheaSwapQuote } from './quote-review'
import {
  getSwapQuoteFailureMessage,
  isSwapQuotePriceMoved,
  isSwapQuoteTimeout,
  isSwapRouteUnavailable,
  NO_SWAP_ROUTE_NOTICE,
  SWAP_APPROVAL_FAILED,
  SWAP_QUOTE_EXPIRED,
  SWAP_QUOTE_UNAVAILABLE,
  SWAP_SIMULATION_FAILED,
  SWAP_SLIPPAGE_SUGGESTION
} from './swap-quote-error-message'

export function isInternalSwapProvider(router: string): boolean {
  return /\brhea(?:\b|_|swap|finance)/i.test(router)
}

const providerNames = new Map([
  ['near-confidential', 'NEAR Confidential Intents'],
  ['nearintents', 'NEAR Intents'],
  ['openocean', 'OpenOcean'],
  ['okx', 'OKX']
])

function providerBadge({ router, routerName }: RheaSwapProviderView) {
  const id = router.trim()
  if (isInternalSwapProvider(id)) return { name: 'Swap provider', iconUrls: [] }
  const slug = id.toLowerCase()
  const iconBase = `https://img.rhea.finance/images/dex/logo-${slug}`
  return {
    name: providerNames.get(slug) ?? routerName ?? id,
    iconUrls: /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug)
      ? [`${iconBase}-simple.svg`, `${iconBase}.svg`]
      : []
  }
}

export function getRheaSwapProviderPresentation(provider: RheaSwapProviderView) {
  return (provider.providerSteps ?? [provider]).map(providerBadge)
}

export const NEAR_CONFIDENTIAL_PROVIDER = { router: 'near-confidential' } as const

export interface SwapProviderOptions {
  readonly provider: RheaSwapProviderView
  readonly isBestPrice?: boolean
  readonly alternatives?: readonly {
    readonly index: number
    readonly provider: RheaSwapProviderView
    readonly isBestPrice: boolean
    readonly amount: string
  }[]
}

export function getSwapProviderOptions(
  quote: RheaSwapQuoteView | null,
  decimals?: number
): SwapProviderOptions | undefined {
  if (!quote) return undefined
  const alternatives = quote.alternatives ?? []
  const best = alternatives.reduce((highest, route) => {
    const amount = BigInt(route.estimatedOut)
    return amount > highest ? amount : highest
  }, BigInt(quote.estimatedOut))
  return {
    provider: quote,
    isBestPrice: isRheaSwapQuoteFresh(quote) && BigInt(quote.estimatedOut) === best,
    alternatives: alternatives.map(route => ({
      index: route.index,
      provider: route,
      isBestPrice: BigInt(route.estimatedOut) === best,
      amount:
        decimals === undefined ? '—' : formatBaseUnitDecimalAmount(route.estimatedOut, decimals)
    }))
  }
}

export class RheaSwapClientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RheaSwapClientError'
  }
}

const TEMPORARY_SWAP_RUNTIME_ERRORS = new Set([
  'Could not establish connection. Receiving end does not exist.',
  'The message port closed before a response was received.',
  'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received',
  'Intents Swap is unavailable',
  'Confidential service is temporarily unavailable'
])

function isInvalidSwapResponse(error: unknown): boolean {
  if (error instanceof EvmWalletClientError) return error.code === 'invalid-response'
  return (
    error instanceof Error &&
    (error.message === 'Invalid EVM runtime result' ||
      error.message === 'RHEA Swap returned an invalid response' ||
      error.message === 'Intents Swap response is invalid')
  )
}

export function isRetryableSwapRead(error: unknown): boolean {
  if (isInvalidSwapResponse(error)) return true
  if (error instanceof EvmWalletClientError) return error.code === 'network-unavailable'
  if (error instanceof Error && TEMPORARY_SWAP_RUNTIME_ERRORS.has(error.message)) return true
  return isSwapQuoteTimeout(error) || (!isSwapRouteUnavailable(error) && isRpcEndpointError(error))
}

export async function retrySwapRead<T>(
  read: () => Promise<T>,
  isCurrent: () => boolean,
  shouldRetry = isRetryableSwapRead
): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (!isCurrent() || !shouldRetry(error)) throw error
    await new Promise<void>(resolve => setTimeout(resolve, 300))
    if (!isCurrent()) throw error
    return read()
  }
}

function isMinimumReturnFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    ((error instanceof EvmWalletClientError && error.code === 'minimum-return-not-met') ||
      error.message === EVM_MINIMUM_RETURN_NOTICE)
  )
}

export function getRheaSwapErrorMessage(error: unknown): string {
  if (isMinimumReturnFailure(error)) return SWAP_SLIPPAGE_SUGGESTION
  if (error instanceof Error && error.message === EVM_APPROVAL_SIMULATION_NOTICE)
    return SWAP_APPROVAL_FAILED
  if (
    (error instanceof EvmWalletClientError && error.code === 'simulation-failed') ||
    (error instanceof Error && error.message === EVM_SWAP_SIMULATION_NOTICE)
  ) {
    return SWAP_SIMULATION_FAILED
  }
  if (
    error instanceof Error &&
    (error.message === 'RHEA Swap quote does not match its request' ||
      error.message === 'RHEA Swap build does not match its quote' ||
      error.message === 'Swap review does not match the requested transfer.' ||
      error.message === 'Private quote execution does not match its reviewed route.')
  ) {
    return 'The swap details changed. Get a new quote.'
  }
  return getSwapQuoteFailureMessage(error)
}

export function getSwapSubmissionErrorMessage(error: unknown): string {
  return isRetryableSwapRead(error)
    ? 'Check Activity for the latest transaction status.'
    : classifyError(error).userMessage
}

interface SwapPreparationContext {
  stage: string
  ordinarySwap: boolean
  quote: RheaSwapQuoteView | null
  quoteKey: string | null
  requestKey: string
}

export function getRheaSwapQuoteFailure(
  error: unknown,
  preparation?: SwapPreparationContext
): { message: string; retryable: boolean; requote?: true; feeShortfall?: true } {
  const message = getRheaSwapErrorMessage(error)
  const stage = preparation?.stage
  const simulation =
    stage === 'evm-prepare-contract-call' ||
    stage === 'evm-estimate-swap' ||
    stage === 'evm-estimate-swap-gas-after-approval'
  const build = stage === 'rhea-prepare'
  if ((simulation && isMinimumReturnFailure(error)) || (build && isSwapQuotePriceMoved(error))) {
    return { message, retryable: true, requote: true }
  }
  if (
    build &&
    (message === SWAP_QUOTE_EXPIRED ||
      (error instanceof Error && /quote.{0,32}expir|expir.{0,32}quote/i.test(error.message)))
  ) {
    return { message: SWAP_QUOTE_EXPIRED, retryable: true, requote: true }
  }
  if (
    preparation?.ordinarySwap &&
    stage === 'evm-prepare-contract-call' &&
    error instanceof EvmWalletClientError &&
    error.code === 'insufficient-funds' &&
    error.shortfallRaw
  ) {
    return { message, retryable: false, feeShortfall: true }
  }
  const preparingSwap = build || simulation || stage === 'rhea-prepare-execution'
  if (
    preparation &&
    (!preparation.ordinarySwap || (!preparingSwap && stage !== 'refresh-review-quote'))
  ) {
    return { message, retryable: classifyError(error).retryable }
  }
  if (message !== NO_SWAP_ROUTE_NOTICE) {
    return {
      message,
      retryable:
        message === SWAP_APPROVAL_FAILED ||
        message === SWAP_SIMULATION_FAILED ||
        message === SWAP_QUOTE_EXPIRED ||
        message === 'Request timed out.'
    }
  }
  if (isSwapRouteUnavailable(error)) return { message, retryable: false }
  const retryRead = isRetryableSwapRead(error)
  if (
    !preparingSwap ||
    !preparation?.quote?.router ||
    !isCurrentRheaSwapQuote(preparation.quote, preparation.quoteKey, preparation.requestKey)
  ) {
    return { message, retryable: retryRead || classifyError(error).retryable }
  }
  if (retryRead) return { message: SWAP_QUOTE_UNAVAILABLE, retryable: true }
  if (error instanceof Error && /^Slippage tolerance exceeded\.?$/i.test(error.message)) {
    return { message: SWAP_SLIPPAGE_SUGGESTION, retryable: false }
  }
  if (isUnmappedError(error)) return { message: SWAP_QUOTE_UNAVAILABLE, retryable: true }
  const classified = classifyError(error)
  return { message: classified.userMessage, retryable: classified.retryable }
}

interface RuntimeMessenger {
  (message: Readonly<Record<string, unknown>>): Promise<unknown>
}

const MAXIMUM_TOKEN_CATALOG_ENTRIES = RHEA_SWAP_CHAIN_CATALOG.length * 2
const MAXIMUM_CONCURRENT_TOKEN_CATALOG_REQUESTS = 4

function tokenCatalogKey(input: {
  readonly direction: 'from' | 'cross-chain-to'
  readonly tokenListChainIds: readonly number[]
}): string {
  return JSON.stringify([
    input.direction,
    [...input.tokenListChainIds].sort((left, right) => left - right)
  ])
}

export function createRheaSwapClient(send: RuntimeMessenger) {
  type Request = Readonly<{ type: string } & Record<string, unknown>>
  const request = async <T>(message: Request, parse: (input: unknown) => T): Promise<T> => {
    const response = await send(message)
    if (response && typeof response === 'object' && !Array.isArray(response)) {
      const error = Reflect.get(response, 'error')
      if (typeof error === 'string') throw new RheaSwapClientError(error)
      if (Object.prototype.hasOwnProperty.call(response, 'result')) {
        try {
          return parse(Reflect.get(response, 'result'))
        } catch (cause) {
          throw new RheaSwapClientError('RHEA Swap returned an invalid response', { cause })
        }
      }
    }
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  }
  const requireSuccess = async (message: Request, failureMessage: string): Promise<void> => {
    const response = await send(message)
    if (
      response &&
      typeof response === 'object' &&
      !Array.isArray(response) &&
      Reflect.get(response, 'success') === true
    )
      return
    const cause =
      response && typeof response === 'object' ? Reflect.get(response, 'error') : undefined
    throw new RheaSwapClientError(failureMessage, typeof cause === 'string' ? { cause } : undefined)
  }
  const tokenCatalog = new Map<string, RheaSwapCatalogResult>()
  const tokenCatalogRequests = new Map<string, Promise<RheaSwapCatalogResult>>()
  const readCachedTokens = (input: {
    readonly direction: 'from' | 'cross-chain-to'
    readonly tokenListChainIds: readonly number[]
  }): RheaSwapCatalogResult | null => {
    if (input.tokenListChainIds.length > 1) {
      const catalogs = [...input.tokenListChainIds]
        .sort((left, right) => left - right)
        .map(chainId =>
          readCachedTokens({ direction: input.direction, tokenListChainIds: [chainId] })
        )
      if (catalogs.some(catalog => !catalog)) return null
      return Object.freeze({
        tokens: Object.freeze(catalogs.flatMap(catalog => catalog?.tokens ?? [])),
        failedChainIds: Object.freeze([])
      })
    }
    return tokenCatalog.get(tokenCatalogKey(input)) ?? null
  }
  const listTokens = async (
    input: {
      readonly direction: 'from' | 'cross-chain-to'
      readonly tokenListChainIds: readonly number[]
    },
    refresh?: boolean
  ): Promise<RheaSwapCatalogResult> => {
    const key = tokenCatalogKey(input)
    const result = await request(
      {
        type: 'GET_RHEA_SWAP_TOKENS',
        direction: input.direction,
        tokenListChainIds: [...input.tokenListChainIds],
        ...(refresh ? { refresh: true } : {})
      },
      parseRheaSwapCatalogResult
    )
    if (result.tokens.length > 0 && result.failedChainIds.length === 0) {
      tokenCatalog.delete(key)
      tokenCatalog.set(key, result)
      while (tokenCatalog.size > MAXIMUM_TOKEN_CATALOG_ENTRIES) {
        const oldest = tokenCatalog.keys().next().value
        if (oldest === undefined) break
        tokenCatalog.delete(oldest)
      }
    }
    return result
  }

  const getTokens = (
    input: {
      readonly direction: 'from' | 'cross-chain-to'
      readonly tokenListChainIds: readonly number[]
    },
    options: { readonly refresh?: boolean } = {}
  ): Promise<RheaSwapCatalogResult> => {
    if (input.tokenListChainIds.length > 1) {
      const chainIds = [...input.tokenListChainIds].sort((left, right) => left - right)
      const results: RheaSwapCatalogResult[] = new Array(chainIds.length)
      let cursor = 0
      const worker = async () => {
        while (cursor < chainIds.length) {
          const index = cursor++
          const chainId = chainIds[index]
          try {
            results[index] = await getTokens(
              { direction: input.direction, tokenListChainIds: [chainId] },
              options
            )
          } catch (error) {
            console.error(error)
            results[index] = { tokens: [], failedChainIds: [chainId] }
          }
        }
      }
      return Promise.all(
        Array.from(
          { length: Math.min(MAXIMUM_CONCURRENT_TOKEN_CATALOG_REQUESTS, chainIds.length) },
          worker
        )
      ).then(() =>
        Object.freeze({
          tokens: Object.freeze(results.flatMap(result => result.tokens)),
          failedChainIds: Object.freeze(results.flatMap(result => result.failedChainIds))
        })
      )
    }
    const key = tokenCatalogKey(input)
    const existing = tokenCatalogRequests.get(key)
    if (existing) return existing
    const cached = options.refresh ? null : tokenCatalog.get(key)
    if (cached) return Promise.resolve(cached)
    const request = listTokens(input, options.refresh).finally(() =>
      tokenCatalogRequests.delete(key)
    )
    tokenCatalogRequests.set(key, request)
    return request
  }

  return Object.freeze({
    readCachedTokens,
    listTokens: (
      input: {
        readonly direction: 'from' | 'cross-chain-to'
        readonly tokenListChainIds: readonly number[]
      },
      options?: { readonly refresh?: boolean }
    ): Promise<RheaSwapCatalogResult> => getTokens(input, options),
    quote: async (
      requestValue: RheaSwapQuoteRequest,
      purpose?:
        | 'wallet-swap'
        | 'public-cross-chain-send'
        | 'confidential-funding'
        | 'private-swap'
        | 'private-transfer'
        | 'private-cross-chain-send'
        | 'private-cross-chain-withdraw'
        | 'public-private-move'
        | 'public-private-send',
      zcashFundingSource?: FundingSource
    ): Promise<RheaSwapQuoteView> => {
      const quoteRequest = parseRheaSwapQuoteRequest(requestValue)
      return request(
        {
          type: 'QUOTE_RHEA_SWAP',
          request: quoteRequest,
          ...(purpose ? { purpose } : {}),
          ...(zcashFundingSource ? { zcashFundingSource } : {})
        },
        parseRheaSwapQuoteView
      )
    },
    selectRoute: async (quoteHandle: string, routeIndex: number): Promise<RheaSwapQuoteView> =>
      request({ type: 'SELECT_RHEA_SWAP_ROUTE', quoteHandle, routeIndex }, parseRheaSwapQuoteView),
    prepare: async (quoteHandle: string): Promise<RheaSwapReviewView> =>
      request({ type: 'PREPARE_RHEA_SWAP', quoteHandle }, parseRheaSwapReviewView),
    getEvmTransactionPlan: async (
      quoteHandle: string,
      estimate?: { binding: RheaSwapTransactionBinding; executionMode: 'main' | 'private' }
    ): Promise<RheaSwapEvmTransactionPlan> =>
      request(
        { type: 'GET_RHEA_SWAP_EVM_PLAN', quoteHandle, ...estimate },
        parseRheaSwapEvmTransactionPlan
      ),
    getEvmSignaturePlan: async (quoteHandle: string): Promise<RheaSwapEvmSignaturePlan> =>
      request(
        { type: 'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN', quoteHandle },
        parseRheaSwapEvmSignaturePlan
      ),
    prepareEvmSignature: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding,
      executionMode: 'main' | 'private' = 'main'
    ): Promise<RheaSwapEvmSignatureReview> =>
      request(
        {
          type: 'PREPARE_RHEA_SWAP_EVM_SIGNATURE',
          quoteHandle,
          binding,
          executionMode
        },
        parseRheaSwapEvmSignatureReview
      ),
    confirmEvmSignature: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      request(
        {
          type: 'CONFIRM_RHEA_SWAP_EVM_SIGNATURE',
          quoteHandle,
          payloadFingerprint
        },
        parseRheaSwapSignedOrderResult
      ),
    cancelEvmSignature: (quoteHandle: string): Promise<void> =>
      requireSuccess(
        { type: 'CANCEL_RHEA_SWAP_EVM_SIGNATURE', quoteHandle },
        'Could not cancel the swap signature.'
      ),
    prepareSolanaTransaction: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding
    ): Promise<RheaSwapSolanaTransactionReview> =>
      request(
        { type: 'PREPARE_RHEA_SWAP_SOLANA', quoteHandle, binding },
        parseRheaSwapSolanaTransactionReview
      ),
    confirmSolanaTransaction: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      request(
        { type: 'CONFIRM_RHEA_SWAP_SOLANA', quoteHandle, payloadFingerprint },
        parseRheaSwapSignedOrderResult
      ),
    cancelSolanaTransaction: (quoteHandle: string): Promise<void> =>
      requireSuccess(
        { type: 'CANCEL_RHEA_SWAP_SOLANA', quoteHandle },
        'Could not cancel the Solana transaction.'
      ),
    prepareNearTransactionBatch: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding
    ): Promise<RheaSwapNearTransactionBatchReview> =>
      request(
        { type: 'PREPARE_RHEA_SWAP_NEAR', quoteHandle, binding },
        parseRheaSwapNearTransactionBatchReview
      ),
    confirmNearTransactionBatch: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      request(
        { type: 'CONFIRM_RHEA_SWAP_NEAR', quoteHandle, payloadFingerprint },
        parseRheaSwapSignedOrderResult
      ),
    cancelNearTransactionBatch: (quoteHandle: string): Promise<void> =>
      requireSuccess(
        { type: 'CANCEL_RHEA_SWAP_NEAR', quoteHandle },
        'Could not cancel the NEAR transactions.'
      ),
    recordTransactionSubmission: async (
      quoteHandle: string,
      sourceHash: string
    ): Promise<RheaSwapSubmissionView> =>
      request(
        { type: 'RECORD_RHEA_SWAP_SUBMISSION', quoteHandle, sourceHash },
        parseRheaSwapSubmissionView
      ),
    reportSubmission: async (quoteHandle: string): Promise<RheaSwapSubmissionView> =>
      request({ type: 'REPORT_RHEA_SWAP_SUBMISSION', quoteHandle }, parseRheaSwapSubmissionView),
    startMonitoring: async (transaction: {
      readonly quoteHandle: string
      readonly accountKey: string
      readonly walletId: string
      readonly accountId: string
      readonly transactionId: string
      readonly isCrossChain: boolean
      readonly destinationAsset?: string
      readonly destinationChain?: string
    }): Promise<void> =>
      requireSuccess(
        { type: 'START_RHEA_SWAP_MONITOR', transaction },
        'Could not start tracking the swap.'
      ),
    discard: (quoteHandle: string): Promise<void> =>
      requireSuccess(
        { type: 'DISCARD_RHEA_SWAP', quoteHandle },
        'Could not discard the swap quote.'
      )
  })
}

export const rheaSwapClient = createRheaSwapClient(message => chrome.runtime.sendMessage(message))
