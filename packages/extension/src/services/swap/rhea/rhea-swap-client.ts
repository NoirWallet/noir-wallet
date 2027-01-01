import {
  parseOmniAccountResult,
  type OmniAccountResult,
  parseRheaSwapCatalogResult,
  parseRheaSwapEvmSignatureReview,
  parseRheaSwapEvmSignaturePlan,
  parseRheaSwapEvmTransactionPlan,
  parseRheaSwapQuoteView,
  parseRheaSwapReviewView,
  parseRheaSwapSignedOrderResult,
  parseRheaSwapSolanaTransactionReview,
  parseRheaSwapNearTransactionBatchReview,
  type RheaSwapCatalogResult,
  type RheaSwapEvmSignatureReview,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapSolanaTransactionReview,
  type RheaSwapNearTransactionBatchReview
} from '@/services/swap/rhea'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { ActivityItem } from '@/core/activity'
import { requiresSigningInteraction } from '@/core/wallet/execution-capability'
import type { FundingSource } from '@/types/wallet'
import type { Network } from '@/types'
import {
  EVM_APPROVAL_SIMULATION_NOTICE,
  EVM_MINIMUM_RETURN_NOTICE,
  EVM_SWAP_SIMULATION_NOTICE
} from '@/core/chains/evm/runtime-contract'
import { classifyError, isRpcEndpointError, presentError } from '@/lib/errors'
import { english, type Translator } from '@/i18n/translator'
import { presentSigningTimeout, signingFailureMessage } from '@/services/hardware/signing-error'
import { withNearNativeCatalogToken } from '@/services/swap/rhea/rhea-swap-near-wrap'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import { isCurrentRheaSwapQuote } from '../quote-review'
import {
  getSwapQuoteIssue,
  swapQuoteIssue,
  type SwapQuoteIssue,
  isSwapQuoteTimeout,
  isSwapRouteUnavailable
} from '@/services/swap/swap-quote-error-message'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'

import {
  isInternalSwapProvider,
  type RheaSwapProvider,
  type RheaSwapProviderView
} from '@/core/swap/rhea-quote-view'
import {
  type OmniAccountAction,
  parseRheaSwapQuoteRequest,
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapQuoteRequest
} from '@/core/swap/rhea-swap-request'

const RHEA_PROVIDER_ICON =
  'https://ref-new-1.s3.amazonaws.com/token/bb4bb7cf14c755976c71067df68bd8b3.png'

const SWAP_PROVIDER_ICON_OVERRIDES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'near-smart': Object.freeze([RHEA_PROVIDER_ICON]),
  'near-smartx': Object.freeze([RHEA_PROVIDER_ICON])
})

const providerNames = new Map([
  ['near-confidential', 'NEAR Confidential Intents'],
  ['nearintents', 'NEAR Intents'],
  ['openocean', 'OpenOcean'],
  ['okx', 'OKX']
])

function providerBadge({ router, routerName }: RheaSwapProvider) {
  const id = router.trim()
  if (isInternalSwapProvider(id)) return { name: 'Swap provider', iconUrls: [] }
  const slug = id.toLowerCase()
  const iconBase = `https://img.rhea.finance/images/dex/logo-${slug}`
  const generatedIcons = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug)
    ? [`${iconBase}-simple.svg`, `${iconBase}.svg`]
    : []
  return {
    name: providerNames.get(slug) ?? routerName ?? id,
    iconUrls: [...(SWAP_PROVIDER_ICON_OVERRIDES[slug] ?? []), ...generatedIcons]
  }
}

export function getRheaSwapProviderPresentation(provider: RheaSwapProviderView) {
  return (provider.providerSteps ?? [provider]).map(providerBadge)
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

export function getRheaSwapIssue(error: unknown, t: Translator = english): SwapQuoteIssue {
  if (isMinimumReturnFailure(error)) return swapQuoteIssue('slippage', t)
  if (error instanceof EvmWalletClientError && error.code === 'quote-expired')
    return swapQuoteIssue('expired', t)
  if (error instanceof Error && error.message === EVM_APPROVAL_SIMULATION_NOTICE)
    return swapQuoteIssue('approval-simulation', t)
  if (
    (error instanceof EvmWalletClientError && error.code === 'simulation-failed') ||
    (error instanceof Error && error.message === EVM_SWAP_SIMULATION_NOTICE)
  )
    return swapQuoteIssue('swap-simulation', t)
  if (
    error instanceof Error &&
    (error.message === 'RHEA Swap quote does not match its request' ||
      error.message === 'RHEA Swap build does not match its quote' ||
      error.message === 'Swap review does not match the requested transfer.' ||
      error.message === 'Private quote execution does not match its reviewed route.')
  ) {
    return swapQuoteIssue('details-changed', t)
  }
  return getSwapQuoteIssue(error, t)
}

export function getRheaSwapErrorMessage(error: unknown): string {
  return getRheaSwapIssue(error).message
}

export const SWAP_AWAITING_BROADCAST_MESSAGE = english('swap.awaitingBroadcast')

export function isSwapAwaitingBroadcastMessage(message: string): boolean {
  return message === SWAP_AWAITING_BROADCAST_MESSAGE
}

export function isSwapAwaitingBroadcast(error: unknown): boolean {
  return error instanceof Error && /signed and waiting to broadcast/.test(error.message)
}

export function getSwapSubmissionErrorMessage(error: unknown, t: Translator = english): string {
  if (isSwapAwaitingBroadcast(error)) return t('swap.awaitingBroadcast')
  if (error instanceof Error && isNearAccessKeyUnavailableMessage(error.message)) {
    return getSwapQuoteIssue(error, t).message
  }
  const signing = signingFailureMessage(error)
  if (signing) return t === english ? signing : presentSigningTimeout(signing, t)
  if (isRetryableSwapRead(error)) return t('swap.checkActivity')
  return presentError(error, t)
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
  preparation?: SwapPreparationContext,
  t: Translator = english
): SwapQuoteIssue & { retryable: boolean; requote?: true; feeShortfall?: true } {
  const issue = getRheaSwapIssue(error, t)
  const stage = preparation?.stage
  const simulation =
    stage === 'evm-prepare-contract-call' ||
    stage === 'evm-estimate-swap' ||
    stage === 'evm-estimate-swap-gas-after-approval'
  if (stage === 'evm-estimate-approval' && issue.reason === 'swap-simulation') {
    return { ...swapQuoteIssue('approval-simulation', t), retryable: true }
  }
  const build = stage === 'rhea-prepare'
  if ((simulation && issue.reason === 'slippage') || (build && issue.reason === 'price-changed')) {
    return { ...issue, retryable: true, requote: true }
  }
  if (
    build &&
    (issue.reason === 'expired' ||
      (error instanceof Error && /quote.{0,32}expir|expir.{0,32}quote/i.test(error.message)))
  ) {
    return { ...swapQuoteIssue('expired', t), retryable: true, requote: true }
  }
  if (
    preparation?.ordinarySwap &&
    stage === 'evm-prepare-contract-call' &&
    error instanceof EvmWalletClientError &&
    error.code === 'insufficient-funds' &&
    error.shortfallRaw
  ) {
    return { ...issue, retryable: false, feeShortfall: true }
  }
  const preparingSwap = build || simulation || stage === 'rhea-prepare-execution'
  if (
    preparation &&
    (!preparation.ordinarySwap || (!preparingSwap && stage !== 'refresh-review-quote'))
  ) {
    return { ...issue, retryable: classifyError(error).retryable }
  }
  if (issue.reason === 'no-route') return { ...issue, retryable: false }
  if (
    preparingSwap &&
    preparation?.quote?.router &&
    isCurrentRheaSwapQuote(preparation.quote, preparation.quoteKey, preparation.requestKey) &&
    issue.reason === 'unavailable' &&
    error instanceof Error &&
    /^Slippage tolerance exceeded\.?$/i.test(error.message)
  ) {
    return { ...swapQuoteIssue('slippage', t), retryable: false }
  }
  return {
    ...issue,
    retryable:
      issue.reason === 'unavailable' ||
      issue.reason === 'approval-simulation' ||
      issue.reason === 'swap-simulation' ||
      issue.reason === 'expired' ||
      issue.reason === 'timeout' ||
      issue.reason === 'provider-unavailable'
  }
}

interface RuntimeMessenger {
  (message: Readonly<Record<string, unknown>>): Promise<unknown>
}

export type RheaExecutionReview =
  | Readonly<{ kind: 'message'; review: RheaSwapEvmSignatureReview }>
  | Readonly<{ kind: 'transaction'; review: RheaSwapSolanaTransactionReview }>
  | Readonly<{ kind: 'batch'; review: RheaSwapNearTransactionBatchReview }>
  | Readonly<{ kind: 'exchange'; review: RheaSwapNearTransactionBatchReview }>

type NearWrapExchange = Readonly<{
  sender: string
  kind: 'direct-wrap' | 'direct-unwrap'
  amountYocto: string
}>

const NEAR_WRAP_ID = /^near-wrap:[0-9A-Za-z:_-]{1,120}$/

function executionTarget(handle: string) {
  if (!handle.startsWith('near-wrap:')) return { quoteHandle: handle }
  if (!NEAR_WRAP_ID.test(handle)) throw new Error('Invalid NEAR exchange ID')
  return { exchangeId: handle }
}

function parseExecutionReview(
  value: unknown,
  binding: RheaSwapTransactionBinding | NearWrapExchange
): RheaExecutionReview {
  if (!value || typeof value !== 'object' || !('kind' in value) || !('review' in value))
    throw new Error('Invalid swap review')
  if (!('quoteHandle' in binding)) {
    if (value.kind !== 'exchange') throw new Error('Unexpected swap action')
    const review = parseRheaSwapNearTransactionBatchReview(value.review)
    if (
      !NEAR_WRAP_ID.test(review.quoteHandle) ||
      review.executionId !== review.quoteHandle ||
      review.sender !== binding.sender
    ) {
      throw new Error('NEAR exchange review does not match its request')
    }
    return Object.freeze({ kind: 'exchange', review })
  }
  let result: RheaExecutionReview
  if (value.kind === 'message') {
    result = { kind: value.kind, review: parseRheaSwapEvmSignatureReview(value.review) }
  } else if (value.kind === 'transaction') {
    result = { kind: value.kind, review: parseRheaSwapSolanaTransactionReview(value.review) }
  } else if (value.kind === 'batch') {
    result = { kind: value.kind, review: parseRheaSwapNearTransactionBatchReview(value.review) }
  } else {
    throw new Error('Unexpected swap action')
  }
  const { review } = result
  if (
    review.quoteHandle.startsWith('near-wrap:') ||
    review.quoteHandle !== binding.quoteHandle ||
    review.executionId !== binding.executionId ||
    review.chainId !== binding.origin.chainId ||
    (result.kind === 'message'
      ? review.sender.toLowerCase() !== binding.sender.toLowerCase()
      : review.sender !== binding.sender)
  ) {
    throw new Error('Swap review does not match its quote')
  }
  return Object.freeze(result)
}

const MAXIMUM_TOKEN_CATALOG_ENTRIES = RHEA_SWAP_CHAIN_CATALOG.length * 2
const MAXIMUM_CONCURRENT_TOKEN_CATALOG_REQUESTS = 4
const RHEA_SWAP_TOKEN_CATALOG_TTL_MS = 60 * 60 * 1_000

function tokenCatalogKey(input: {
  readonly direction: 'from' | 'cross-chain-to'
  readonly tokenListChainIds: readonly number[]
}): string {
  return JSON.stringify([
    input.direction,
    [...input.tokenListChainIds].sort((left, right) => left - right)
  ])
}

function presentFromCatalog(result: RheaSwapCatalogResult): RheaSwapCatalogResult {
  const tokens = withNearNativeCatalogToken(result.tokens)
  if (tokens === result.tokens) return result
  return Object.freeze({
    tokens: Object.freeze(tokens),
    failedChainIds: result.failedChainIds
  })
}

function parseNearWrapExchangeResult(
  value: unknown,
  expectedId: string
): {
  readonly exchangeId: string
  readonly sourceHash: string
  readonly transactionId: string
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('NEAR wrap exchange result is invalid')
  }
  const exchangeId = Reflect.get(value, 'exchangeId')
  const sourceHash = Reflect.get(value, 'sourceHash')
  const transactionId = Reflect.get(value, 'transactionId')
  if (
    exchangeId !== expectedId ||
    typeof sourceHash !== 'string' ||
    sourceHash.length === 0 ||
    sourceHash.length > 128 ||
    typeof transactionId !== 'string' ||
    transactionId.length === 0 ||
    transactionId.length > 160
  ) {
    throw new Error('NEAR wrap exchange result is invalid')
  }
  return Object.freeze({ exchangeId, sourceHash, transactionId })
}

function parseNearWrapSpendable(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('NEAR wrap spendable balance is invalid')
  }
  const spendableRaw = Reflect.get(value, 'spendableRaw')
  if (typeof spendableRaw !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(spendableRaw)) {
    throw new Error('NEAR wrap spendable balance is invalid')
  }
  return spendableRaw
}

function parseNearDirectNativeHold(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RHEA Swap NEAR native hold is invalid')
  }
  const holdRaw = Reflect.get(value, 'holdRaw')
  if (typeof holdRaw !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(holdRaw)) {
    throw new Error('RHEA Swap NEAR native hold is invalid')
  }
  return holdRaw
}

function parseNearDirectNetworkFee(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RHEA Swap NEAR network fee is invalid')
  }
  const networkFeeRaw = Reflect.get(value, 'networkFeeRaw')
  if (typeof networkFeeRaw !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(networkFeeRaw)) {
    throw new Error('RHEA Swap NEAR network fee is invalid')
  }
  return networkFeeRaw
}

export function createRheaSwapClient(send: RuntimeMessenger) {
  function parseAuthorization(value: unknown) {
    if (typeof value !== 'boolean') throw new Error('Invalid swap order authorization')
    return value
  }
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
  const tokenCatalog = new Map<
    string,
    Readonly<{ value: RheaSwapCatalogResult; expiresAt: number }>
  >()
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
    const key = tokenCatalogKey(input)
    const cached = tokenCatalog.get(key)
    if (!cached || cached.expiresAt <= Date.now()) {
      tokenCatalog.delete(key)
      return null
    }
    return presentFromCatalog(cached.value)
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
      tokenCatalog.set(
        key,
        Object.freeze({ value: result, expiresAt: Date.now() + RHEA_SWAP_TOKEN_CATALOG_TTL_MS })
      )
      while (tokenCatalog.size > MAXIMUM_TOKEN_CATALOG_ENTRIES) {
        const oldest = tokenCatalog.keys().next().value
        if (oldest === undefined) break
        tokenCatalog.delete(oldest)
      }
    }
    return presentFromCatalog(result)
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
    const cached = options.refresh ? null : readCachedTokens(input)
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
    omniAccount: (quoteHandle: string, action: OmniAccountAction): Promise<OmniAccountResult> =>
      request({ type: 'RESOLVE_RHEA_OMNI_ACCOUNT', quoteHandle, action }, parseOmniAccountResult),
    confirmOmniTrade: (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapReviewView> =>
      request(
        { type: 'CONFIRM_RHEA_OMNI_TRADE', quoteHandle, payloadFingerprint },
        parseRheaSwapReviewView
      ),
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
    prepareExecution: async (
      input: RheaSwapTransactionBinding | NearWrapExchange,
      executionMode: 'main' | 'private' = 'main',
      options?: Readonly<{ stationPaysGas?: boolean }>
    ): Promise<RheaExecutionReview> =>
      request(
        {
          type: 'PREPARE_RHEA_SWAP_EXECUTION',
          ...('quoteHandle' in input
            ? {
                quoteHandle: input.quoteHandle,
                binding: input,
                executionMode,
                ...(options?.stationPaysGas === true ? { stationPaysGas: true } : {})
              }
            : { exchange: input })
        },
        value => parseExecutionReview(value, input)
      ),
    confirmExecution: async (handle: string, payloadFingerprint: string) => {
      const target = executionTarget(handle)
      return request(
        { type: 'CONFIRM_RHEA_SWAP_EXECUTION', ...target, payloadFingerprint },
        value => {
          if (target.exchangeId) return parseNearWrapExchangeResult(value, handle)
          const result = parseRheaSwapSignedOrderResult(value)
          if (result.submission.quoteHandle !== handle) throw new Error('Unexpected swap result')
          return result
        }
      )
    },
    cancelExecution: async (handle: string): Promise<void> =>
      requireSuccess(
        { type: 'CANCEL_RHEA_SWAP_EXECUTION', ...executionTarget(handle) },
        'Could not cancel the swap.'
      ),
    readNearDirectNativeHold: async (quoteHandle: string, sender: string): Promise<string> =>
      request(
        { type: 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD', quoteHandle, sender },
        parseNearDirectNativeHold
      ),
    readNearDirectNetworkFee: async (quoteHandle: string, sender: string): Promise<string> =>
      request(
        { type: 'READ_RHEA_SWAP_NEAR_NETWORK_FEE', quoteHandle, sender },
        parseNearDirectNetworkFee
      ),
    readNearWrapExchangeSpendable: async (
      sender: string,
      kind: 'direct-wrap' | 'direct-unwrap'
    ): Promise<string> =>
      request({ type: 'READ_NEAR_WRAP_EXCHANGE_SPENDABLE', sender, kind }, parseNearWrapSpendable),
    getOrderAuthorization: (transactionId: string) =>
      request({ type: 'GET_RHEA_ORDER_AUTHORIZATION', transactionId }, parseAuthorization),
    authorizeOrderStatus: (transactionId: string) =>
      request({ type: 'AUTHORIZE_RHEA_ORDER_STATUS', transactionId }, parseAuthorization),
    discard: (quoteHandle: string): Promise<void> =>
      requireSuccess(
        { type: 'DISCARD_RHEA_SWAP', quoteHandle },
        'Could not discard the swap quote.'
      )
  })
}

export const rheaSwapClient = createRheaSwapClient(message => chrome.runtime.sendMessage(message))

export function pendingHardwareRheaOrderId(
  item: ActivityItem | null | undefined,
  account:
    | {
        readonly walletId: string
        readonly accountId: string
        readonly walletSource?: Parameters<typeof requiresSigningInteraction>[0]
      }
    | null
    | undefined,
  currentNetwork: Network,
  network: Network
): string | null {
  const originChainId = item?.snapshot?.protocol?.origin.chainId
  if (
    !item ||
    item.source !== 'wallet-v2' ||
    (item.status !== 'broadcast' && item.status !== 'confirming') ||
    item.snapshot?.protocol?.provider !== 'rhea-cross-chain-dex' ||
    (originChainId !== 'near:mainnet' && !originChainId?.startsWith('eip155:')) ||
    !requiresSigningInteraction(account?.walletSource) ||
    account?.walletId !== item.scope.keyDomainId ||
    account.accountId !== item.scope.accountId ||
    currentNetwork !== network
  )
    return null
  return item.id
}

export async function resolveSwapProviderQuote(
  quote: RheaSwapQuoteView,
  provider: string,
  client: Pick<typeof rheaSwapClient, 'selectRoute' | 'discard'> = rheaSwapClient
): Promise<RheaSwapQuoteView | null> {
  if (quote.router === provider) return quote
  try {
    const route = quote.alternatives?.find(candidate => candidate.router === provider)
    if (!route) return null
    const selected = await client.selectRoute(quote.quoteHandle, route.index)
    if (selected.router === provider) return selected
    await client.discard(selected.quoteHandle).catch(() => {})
    return null
  } finally {
    await client.discard(quote.quoteHandle).catch(() => {})
  }
}
