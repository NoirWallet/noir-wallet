import {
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
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapSignedOrderResult,
  type RheaSwapSolanaTransactionReview,
  type RheaSwapNearTransactionBatchReview,
  type RheaSwapSubmissionView
} from '@/core/services/rhea-swap'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { FundingSource } from '@/types/wallet'
import { EVM_MINIMUM_RETURN_NOTICE } from '@/core/chains/evm/runtime-contract'
import { getRheaSwapMinimumAmountMessage } from '@/core/services/rhea-swap/rhea-swap-error'
import { classifyError, isRpcEndpointError } from '@/lib/errors'
import { EvmWalletClientError } from './evm-wallet-client'
import {
  getSwapQuoteFailureMessage,
  isSwapQuotePriceMoved,
  isSwapQuoteTimeout,
  NO_SWAP_ROUTE_NOTICE,
  readSwapErrorReason
} from './swap-quote-error-message'

export function isInternalSwapProvider(router: string): boolean {
  return /\brhea(?:\b|_|swap|finance)/i.test(router)
}

export function getRheaSwapProviderPresentation(router: string, routerName?: string) {
  const id = router.trim()
  if (isInternalSwapProvider(id)) return { name: 'Swap provider', iconUrls: [] }
  const slug = id.toLowerCase()
  const iconBase = `https://img.rhea.finance/images/dex/logo-${slug}`
  return {
    name: slug === 'near-confidential' ? 'NEAR Confidential Intents' : routerName || id,
    iconUrls: /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug)
      ? [`${iconBase}-simple.svg`, `${iconBase}.svg`]
      : []
  }
}

export class RheaSwapClientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RheaSwapClientError'
  }
}

const SWAP_TEMPORARILY_UNAVAILABLE = 'Swap is temporarily unavailable.'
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
  return (
    isSwapQuoteTimeout(error) || (!getSwapQuoteFailureMessage(error) && isRpcEndpointError(error))
  )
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
    console.error(error)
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
  if (isMinimumReturnFailure(error)) return EVM_MINIMUM_RETURN_NOTICE
  if (
    isInvalidSwapResponse(error) ||
    (error instanceof Error && TEMPORARY_SWAP_RUNTIME_ERRORS.has(error.message))
  ) {
    return SWAP_TEMPORARILY_UNAVAILABLE
  }
  if (error instanceof EvmWalletClientError && error.code === 'network-unavailable') {
    return 'Could not reach the source network. Please try again shortly.'
  }
  if (isSwapQuotePriceMoved(error))
    return getSwapQuoteFailureMessage(error) ?? classifyError(error).userMessage
  if (!(error instanceof RheaSwapClientError)) return classifyError(error).userMessage
  if (error.message === 'RHEA Swap quote does not match its request') {
    return 'Swap quote details could not be verified. Get a new quote.'
  }
  if (error.message === 'RHEA Swap build does not match its quote') {
    return 'Swap transaction details differ from the quote. Get a new quote.'
  }
  if (error.message === 'The approval or Swap transaction reverted during simulation.') {
    return NO_SWAP_ROUTE_NOTICE
  }
  return (
    getSwapQuoteFailureMessage(error) ??
    classifyError(new Error(readSwapErrorReason(error.message))).userMessage
  )
}

export function getSwapPrepareRequoteMessage(stage: string, error: unknown): string | null {
  if (
    (stage === 'evm-prepare-contract-call' || stage === 'evm-estimate-swap-gas-after-approval') &&
    isMinimumReturnFailure(error)
  )
    return EVM_MINIMUM_RETURN_NOTICE
  if (stage !== 'rhea-prepare') return null
  if (isSwapQuotePriceMoved(error)) return getRheaSwapErrorMessage(error)
  return error instanceof Error && /quote.{0,32}expir|expir.{0,32}quote/i.test(error.message)
    ? 'Swap quote expired. Refresh it and try again.'
    : null
}

export function getRheaSwapQuoteFailure(error: unknown): {
  message: string
  retryable: boolean
} {
  const specific = getSwapQuoteFailureMessage(error)
  const minimum = error instanceof Error ? getRheaSwapMinimumAmountMessage(error.message) : null
  return {
    message: isMinimumReturnFailure(error)
      ? EVM_MINIMUM_RETURN_NOTICE
      : (minimum ?? NO_SWAP_ROUTE_NOTICE),
    retryable:
      isRetryableSwapRead(error) ||
      specific === 'Quote unavailable. Please try again.' ||
      (!specific && classifyError(error).retryable)
  }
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
