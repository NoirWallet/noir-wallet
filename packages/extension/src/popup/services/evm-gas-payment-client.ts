import { DedupPromise, TimeoutError, withTimeout } from '@/lib/async-utils'
import {
  EVM_GAS_POPUP_TIMEOUT_PADDING_MS,
  EVM_GAS_SEND_TIMEOUT_MS
} from '@/infrastructure/chains/evm/gas-payment/timeouts'
import {
  parseTransactionGraph,
  parseTransactionId,
  type TransactionId
} from '@/core/transactions/domain'
import type { TransactionGraph } from '@/core/transactions/domain'
import type { EvmTransferSubmission } from '@/popup/services/evm-wallet-client'
import {
  isEvmUserOperationSubmission,
  rememberEvmSponsoredTransfer,
  type EvmGasPaymentDelegation,
  type EvmGasPaymentDelegationState
} from '@/popup/services/evm-gas-payment'

const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/
const TIERS = ['low', 'standard', 'fast'] as const
const RETRIABLE_CODES = new Set([
  'gas-quote-unavailable',
  'gas-quote-timeout',
  'upstream-timeout',
  'network-unavailable',
  'unavailable',
  'request-failed',
  'timeout'
])
const GAS_PRICE_CACHE_MS = 15_000
const TOKEN_QUOTE_CACHE_MS = 30_000
export const EVM_SPONSORED_RESUME_TIMEOUT_MS =
  EVM_GAS_SEND_TIMEOUT_MS + EVM_GAS_POPUP_TIMEOUT_PADDING_MS

export interface EvmGasPaymentRuntimeMessenger {
  (message: Readonly<Record<string, unknown>>): Promise<unknown>
}

export interface EvmGasPaymentDelegationResult extends EvmGasPaymentDelegation {
  readonly degraded: boolean
}

export interface EvmGasTokenQuote {
  readonly assetId: string
  readonly feeRaw: string | null
  readonly tierFeeRaw: Partial<Record<(typeof TIERS)[number], string>>
  readonly unavailable: { readonly message: string; readonly retriable: boolean } | null
}

export interface EvmGasPaymentQuoteResult extends EvmGasPaymentDelegationResult {
  readonly quotedAt: number
  readonly tokens: readonly EvmGasTokenQuote[]
}

export interface EvmSponsoredReview {
  readonly transactionId: TransactionId
  readonly payloadFingerprint: string
  readonly expiresAt: number
  readonly quotedAt: number
  readonly feeRaw: string
  readonly feeTokenAssetId: string
  readonly delegation: EvmGasPaymentDelegation
  readonly graph: TransactionGraph | null
}

export class EvmGasPaymentClientError extends Error {
  readonly code: string
  readonly retriable: boolean
  readonly review?: EvmSponsoredReview
  readonly graph: TransactionGraph | null

  constructor(
    code: string,
    message: string,
    retriable: boolean,
    review?: EvmSponsoredReview,
    graph?: TransactionGraph | null
  ) {
    super(message)
    this.name = 'EvmGasPaymentClientError'
    this.code = code
    this.retriable = retriable
    this.review = review
    this.graph = graph ?? null
  }
}

interface PrefetchCacheEntry {
  readonly gasPriceAt: number
  readonly quotesAt: number
  readonly value: EvmGasPaymentDelegationResult
}

const prefetchDedup = new Map<string, DedupPromise<EvmGasPaymentDelegationResult>>()
const prefetchCache = new Map<string, PrefetchCacheEntry>()
const quoteDedup = new Map<string, DedupPromise<EvmGasPaymentQuoteResult>>()

/**
 * Popup client for the sponsored-transfer messages.
 * The background contract is owned by another change. Responses use the same
 * `{ result }` / `{ error: { code, message } }` envelope as the EVM wallet client.
 * A timeout is retriable. `manualRetry: true` is sent only for an explicit retry.
 */
export function createEvmGasPaymentClient(sendMessage: EvmGasPaymentRuntimeMessenger) {
  const call = async (message: Readonly<Record<string, unknown>>, timeoutMs: number) => {
    try {
      return await withTimeout(sendMessage(message), timeoutMs, String(message.type))
    } catch (error) {
      if (error instanceof TimeoutError || error instanceof EvmGasPaymentClientError) {
        if (error instanceof TimeoutError) {
          throw new EvmGasPaymentClientError('gas-quote-timeout', 'Request timed out.', true)
        }
        throw error
      }
      throw new EvmGasPaymentClientError('gas-quote-unavailable', 'Request failed.', true)
    }
  }

  return {
    prefetch: async (
      key: string,
      chainId: string,
      timeoutMs: number
    ): Promise<EvmGasPaymentDelegationResult> => {
      const cached = prefetchCache.get(key)
      const now = Date.now()
      if (
        cached &&
        now - cached.gasPriceAt < GAS_PRICE_CACHE_MS &&
        now - cached.quotesAt < TOKEN_QUOTE_CACHE_MS
      ) {
        return cached.value
      }
      const dedup = dedupFor(prefetchDedup, key)
      return dedup.run(async () => {
        const value = parseDelegationResult(
          await call(
            { type: 'ESTIMATE_EVM_GAS_PAYMENT_QUOTE', chainId, phase: 'prefetch' },
            timeoutMs
          )
        )
        const stamped = Date.now()
        prefetchCache.set(key, { gasPriceAt: stamped, quotesAt: stamped, value })
        return value
      })
    },
    estimateQuote: async (
      key: string,
      message: Readonly<Record<string, unknown>>,
      timeoutMs: number,
      dedup: boolean
    ): Promise<EvmGasPaymentQuoteResult> => {
      const run = async () =>
        parseQuoteResult(
          await call(
            { ...message, type: 'ESTIMATE_EVM_GAS_PAYMENT_QUOTE', phase: 'quote' },
            timeoutMs
          )
        )
      if (!dedup) return run()
      return dedupFor(quoteDedup, key).run(run)
    },
    prepare: async (
      message: Readonly<Record<string, unknown>>,
      timeoutMs: number
    ): Promise<EvmSponsoredReview> =>
      parseReview(await call({ type: 'PREPARE_EVM_SPONSORED_TRANSFER', ...message }, timeoutMs)),
    refresh: async (transactionId: TransactionId, timeoutMs: number): Promise<EvmSponsoredReview> =>
      parseReview(await call({ type: 'REFRESH_EVM_SPONSORED_TRANSFER', transactionId }, timeoutMs)),
    approve: async (
      transactionId: TransactionId,
      payloadFingerprint: string,
      timeoutMs: number
    ): Promise<EvmTransferSubmission> =>
      parseSubmission(
        await call(
          {
            type: 'APPROVE_EVM_SPONSORED_TRANSFER',
            transactionId,
            payloadFingerprint
          },
          timeoutMs
        )
      ),
    resumeSponsoredTransfer: async (
      transactionId: TransactionId,
      timeoutMs = EVM_SPONSORED_RESUME_TIMEOUT_MS
    ): Promise<EvmTransferSubmission> =>
      parseSubmission(
        await call({ type: 'RESUME_EVM_SPONSORED_TRANSFER', transactionId }, timeoutMs)
      )
  }
}

export const evmGasPaymentClient = createEvmGasPaymentClient(message =>
  chrome.runtime.sendMessage(message)
)

function dedupFor<T>(map: Map<string, DedupPromise<T>>, key: string): DedupPromise<T> {
  const existing = map.get(key)
  if (existing) return existing
  const created = new DedupPromise<T>()
  map.set(key, created)
  return created
}

function unwrap(value: unknown): unknown {
  if (value === undefined || value === null) {
    throw new EvmGasPaymentClientError(
      'gas-quote-unavailable',
      'The fee quote is unavailable.',
      true
    )
  }
  const record = plainRecord(value, 'EVM gas payment response')
  if ('error' in record) {
    if (Object.keys(record).some(key => key !== 'error')) {
      throw new EvmGasPaymentClientError('invalid-response', 'Invalid fee payment response.', false)
    }
    throw parseClientError(record.error)
  }
  if ('result' in record) return record.result
  return record
}

function parseDelegationResult(value: unknown): EvmGasPaymentDelegationResult {
  const record = unwrapRecord(value)
  return {
    ...parseDelegation(record.delegation ?? record),
    degraded: record.degraded === true
  }
}

function parseQuoteResult(value: unknown): EvmGasPaymentQuoteResult {
  const record = unwrapRecord(value)
  const quotedAt =
    typeof record.quotedAt === 'number' && Number.isSafeInteger(record.quotedAt)
      ? record.quotedAt
      : Date.now()
  const listed = Array.isArray(record.tokens) ? record.tokens : []
  const tokens: EvmGasTokenQuote[] = []
  for (const item of listed) {
    try {
      tokens.push(parseTokenQuote(item))
    } catch {
      // Skip a token the response did not describe.
    }
  }
  return {
    ...parseDelegation(record.delegation ?? record),
    degraded: record.degraded === true,
    quotedAt,
    tokens
  }
}

function parseReview(value: unknown): EvmSponsoredReview {
  const record = unwrapRecord(value)
  const review = plainRecord(record.review ?? record, 'Sponsored review')
  const transactionId = parseTransactionId(review.transactionId ?? review.reviewId)
  const payloadFingerprint = readShortText(
    review.payloadFingerprint,
    'Sponsored review fingerprint'
  )
  const expiresAt = readTimestamp(review.expiresAt, 'Sponsored review expiry')
  const quotedAt =
    typeof review.quotedAt === 'number' && Number.isSafeInteger(review.quotedAt)
      ? review.quotedAt
      : Date.now()
  const feeRaw = readRawAmount(review.feeRaw, 'Sponsored review fee')
  const feeTokenAssetId = readShortText(review.feeTokenAssetId, 'Sponsored fee token')
  const graph = readGraph(review.graph)
  rememberIfSponsored(graph, transactionId)
  return {
    transactionId,
    payloadFingerprint,
    expiresAt,
    quotedAt,
    feeRaw,
    feeTokenAssetId,
    delegation: parseDelegation(review.delegation ?? review),
    graph
  }
}

function parseSubmission(value: unknown): EvmTransferSubmission {
  const record = unwrapRecord(value)
  const graph = readGraph(record.graph)
  if (!graph)
    throw new EvmGasPaymentClientError('invalid-response', 'Invalid fee payment response.', false)
  const status = record.status === 'broadcast' ? 'broadcast' : 'signed-pending-broadcast'
  rememberIfSponsored(graph, graph.root.id)
  return { status, graph }
}

function parseTokenQuote(value: unknown): EvmGasTokenQuote {
  const record = plainRecord(value, 'Sponsored token quote')
  const assetId = readShortText(record.assetId, 'Sponsored token')
  const unavailable = record.unavailable
    ? {
        message:
          typeof unavailableMessage(record.unavailable) === 'string'
            ? unavailableMessage(record.unavailable)
            : 'Unavailable',
        retriable: unavailableRetriable(record.unavailable)
      }
    : null
  return {
    assetId,
    feeRaw:
      typeof record.feeRaw === 'string' && RAW_AMOUNT.test(record.feeRaw) ? record.feeRaw : null,
    tierFeeRaw: parseTierFees(record.tierFeeRaw),
    unavailable
  }
}

function parseTierFees(value: unknown): EvmGasTokenQuote['tierFeeRaw'] {
  if (!value || typeof value !== 'object') return {}
  const fees: EvmGasTokenQuote['tierFeeRaw'] = {}
  for (const tier of TIERS) {
    const fee = (value as Record<string, unknown>)[tier]
    if (typeof fee === 'string' && RAW_AMOUNT.test(fee)) fees[tier] = fee
  }
  return fees
}

function parseDelegation(value: unknown): EvmGasPaymentDelegation {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
  const state = record?.state ?? record?.delegationState
  const delegate = record?.delegate ?? record?.currentDelegate
  const parsed = isDelegationState(state) ? state : 'ours'
  return {
    state: parsed,
    ...(typeof delegate === 'string' && /^0x[0-9a-fA-F]{40}$/.test(delegate) ? { delegate } : {})
  }
}

function parseClientError(value: unknown): EvmGasPaymentClientError {
  const record = plainRecord(value, 'EVM gas payment error')
  const code =
    typeof record.code === 'string' && record.code.length <= 64 ? record.code : 'request-failed'
  const message =
    typeof record.message === 'string' &&
    record.message.trim().length > 0 &&
    record.message.length <= 256
      ? record.message
      : 'The fee payment could not be completed.'
  const retryFlag = record.retryable ?? record.retriable
  const retriable = typeof retryFlag === 'boolean' ? retryFlag : RETRIABLE_CODES.has(code)
  let review: EvmSponsoredReview | undefined
  if (record.review !== undefined || code === 'gas-fee-changed') {
    try {
      review = parseReview(record.review ?? record)
    } catch {
      review = undefined
    }
  }
  let graph: TransactionGraph | null = null
  if (record.graph !== undefined) {
    try {
      graph = readGraph(record.graph)
    } catch {
      graph = null
    }
  }
  return new EvmGasPaymentClientError(code, message, retriable, review, graph)
}

function unwrapRecord(value: unknown): Record<string, unknown> {
  return plainRecord(unwrap(value), 'EVM gas payment result')
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EvmGasPaymentClientError('invalid-response', `Invalid ${label}.`, false)
  }
  return value as Record<string, unknown>
}

function readGraph(value: unknown): TransactionGraph | null {
  if (value === undefined || value === null) return null
  rememberRawSubmission(value)
  try {
    return parseTransactionGraph(value)
  } catch {
    const stripped = stripSubmission(value)
    if (!stripped)
      throw new EvmGasPaymentClientError('invalid-response', 'Invalid fee payment response.', false)
    return parseTransactionGraph(stripped)
  }
}

function rememberRawSubmission(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const root = (value as { root?: { id?: unknown; intent?: unknown } }).root
  if (typeof root?.id === 'string' && isEvmUserOperationSubmission(root.intent)) {
    rememberEvmSponsoredTransfer(root.id)
  }
}

function rememberIfSponsored(graph: TransactionGraph | null, transactionId: string): void {
  if (graph && isEvmUserOperationSubmission(graph.root.intent)) {
    rememberEvmSponsoredTransfer(transactionId)
  }
}

function stripSubmission(value: unknown): unknown {
  try {
    const copy = structuredClone(value) as { root?: { intent?: Record<string, unknown> } }
    if (copy.root?.intent && 'submission' in copy.root.intent) delete copy.root.intent.submission
    return copy
  } catch {
    return null
  }
}

function readRawAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !RAW_AMOUNT.test(value)) {
    throw new EvmGasPaymentClientError('invalid-response', `Invalid ${label}.`, false)
  }
  return value
}

function readTimestamp(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new EvmGasPaymentClientError('invalid-response', `Invalid ${label}.`, false)
  }
  return value
}

function readShortText(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    value.length === 0 ||
    value.length > 256
  ) {
    throw new EvmGasPaymentClientError('invalid-response', `Invalid ${label}.`, false)
  }
  return value
}

function unavailableMessage(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 160)
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { message?: unknown }).message === 'string'
  ) {
    return (value as { message: string }).message.slice(0, 160)
  }
  return 'Unavailable'
}

function unavailableRetriable(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const record = value as { retriable?: unknown; retryable?: unknown }
  return record.retryable === true || record.retriable === true
}

function isDelegationState(value: unknown): value is EvmGasPaymentDelegationState {
  return value === 'none' || value === 'ours' || value === 'other' || value === 'contract'
}
