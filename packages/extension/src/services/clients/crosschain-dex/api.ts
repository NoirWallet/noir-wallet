import { RHEA_CATALOG_BASE_URL } from '@/config/intents'
import { NYM_BROADCAST_UNAVAILABLE_MESSAGE } from '@/core/nym/failure-message'
import { isNymTunnelError, isNymUnsentError } from '@/core/nym/private-fetch-relay'
import { isNymRoutedRequest, nymRequestTimeoutMs } from '@/core/nym/routing-state'
import {
  FetchResponseTooLargeError,
  FetchTimeoutError,
  fetchWithTimeout,
  jsonRequestInit
} from '@/lib/fetch-utils'
import { classifyRheaQuoteFailure } from './quote-failure'
import { normalizeCrossChainToTokenList, normalizeFromTokenList } from './token-catalog'
import type {
  SwapOrderStatusDataRaw,
  SwapOrderSubmitDataRaw,
  SwapReportRequestRaw,
  SwapTokenListItem
} from './protocol'
import {
  getRheaSwapMinimumAmountMessage,
  RheaSwapHttpError,
  type RheaSwapErrorStage
} from './error'
import { RHEA_SWAP_API_BASE } from '@/services/clients/near-intents/constants'

const DEFAULT_TIMEOUT_MS = 15_000
const MAXIMUM_RESPONSE_BYTES = 2 * 1024 * 1024
const MAXIMUM_TOKEN_CATALOG_RESPONSE_BYTES = 8 * 1024 * 1024
const DEFAULT_RETRIES = 2

export interface RheaSwapApiConfig {
  apiKey?: string
  timeoutMs?: number
  fetch?: typeof fetch
  retry?: { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; jitter?: boolean }
}

interface TokenListRequest {
  chainId: number
}

interface ApiRequestOptions {
  signal?: AbortSignal
}

interface RequestOptions extends ApiRequestOptions {
  query?: Record<string, string | number | undefined>
  body?: unknown
  retryable?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value && value === value.trim() ? value : null
}

function safeProviderMessage(value: unknown): string | null {
  if (!isRecord(value)) return null
  const message = typeof value.msg === 'string' ? value.msg : ''
  return getRheaSwapMinimumAmountMessage(message)
}

export class RheaSwapApi {
  private readonly baseUrl: string
  constructor(private readonly config: RheaSwapApiConfig) {
    this.baseUrl = RHEA_SWAP_API_BASE.replace(/\/$/, '')
  }

  quote(body: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request('/crosschain/swap/quote', 'quote', 'POST', {
      body,
      signal,
      retryable: true
    })
  }

  build(body: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request('/crosschain/swap/swap', 'build', 'POST', { body, signal })
  }

  submitOrder(body: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request('/api/swap/order-submit', 'submit', 'POST', { body, signal })
  }

  report(body: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request('/crosschain/swap/report', 'report', 'POST', { body, signal })
  }

  orderStatus(
    query: Record<string, string | number | undefined>,
    signal?: AbortSignal
  ): Promise<unknown> {
    return this.request('/api/swap/order-status', 'status', 'GET', {
      query,
      signal,
      retryable: true
    })
  }

  fromTokens(chainId: number, signal?: AbortSignal): Promise<unknown> {
    return this.request(`/get_chain_prices/${chainId}.json`, 'tokens', 'GET', {
      signal,
      retryable: true
    })
  }

  crossChainToTokens(chainId: number, signal?: AbortSignal): Promise<unknown> {
    return this.request(`/supported_to_tokens/${chainId}.json`, 'tokens', 'GET', {
      signal,
      retryable: true
    })
  }

  submitOrderRaw = async (
    request: { router: string; quoteId: string; signature: string; signingScheme?: string },
    options: ApiRequestOptions = {}
  ): Promise<SwapOrderSubmitDataRaw> => {
    const raw = await this.submitOrder(request, options.signal)
    const router = isRecord(raw) ? readString(raw.router) : null
    const orderId = isRecord(raw) ? readString(raw.orderId) : null
    const chainId = isRecord(raw) ? raw.chainId : undefined
    if (
      !router ||
      !orderId ||
      (chainId !== undefined && typeof chainId !== 'number' && typeof chainId !== 'string')
    ) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'submit',
        'RHEA Swap order response is invalid'
      )
    }
    return { router, orderId, ...(chainId === undefined ? {} : { chainId }) }
  }

  reportRaw = async (
    body: SwapReportRequestRaw,
    options: ApiRequestOptions = {}
  ): Promise<{ id?: number | string; from_hash?: string }> => {
    const report = {
      sender: body.sender,
      recipient: body.recipient,
      from_hash: body.from_hash,
      from_token: body.from_token,
      to_token: body.to_token,
      deposit_address: body.deposit_address,
      from_chain: body.from_chain,
      to_chain: body.to_chain,
      is_cross_chain: body.is_cross_chain,
      amount_in: body.amount_in,
      estimated_out: body.estimated_out,
      router: body.router,
      tx_type: body.tx_type,
      multi_addr: body.multi_addr,
      swapId: body.swapId
    }
    const raw = await this.report(report, options.signal)
    if (
      !isRecord(raw) ||
      (raw.id !== undefined && typeof raw.id !== 'number' && typeof raw.id !== 'string') ||
      (raw.from_hash !== undefined && typeof raw.from_hash !== 'string')
    ) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'report',
        'RHEA Swap report response is invalid'
      )
    }
    return {
      ...(raw.id === undefined ? {} : { id: raw.id }),
      ...(raw.from_hash === undefined ? {} : { from_hash: raw.from_hash })
    }
  }

  getOrderStatusRaw = async (
    params: { recordId: string } | { orderId: string; router: string; chainId?: string },
    options: ApiRequestOptions = {}
  ): Promise<SwapOrderStatusDataRaw> => {
    const raw = await this.orderStatus(params, options.signal)
    if (!isRecord(raw)) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'status',
        'RHEA Swap status response is invalid'
      )
    }
    return raw as SwapOrderStatusDataRaw
  }

  getFromTokens = (
    request: TokenListRequest,
    options: ApiRequestOptions = {}
  ): Promise<SwapTokenListItem[]> => {
    return this.getCatalog('from', request, options)
  }

  getCrossChainToTokens = (
    request: TokenListRequest,
    options: ApiRequestOptions = {}
  ): Promise<SwapTokenListItem[]> => {
    return this.getCatalog('cross-chain-to', request, options)
  }

  private async getCatalog(
    direction: 'from' | 'cross-chain-to',
    request: TokenListRequest,
    options: ApiRequestOptions
  ): Promise<SwapTokenListItem[]> {
    if (!Number.isSafeInteger(request.chainId) || request.chainId <= 0) {
      throw new RheaSwapHttpError('INVALID_REQUEST', 'tokens', 'Token catalog chain is invalid')
    }
    const raw =
      direction === 'from'
        ? await this.fromTokens(request.chainId, options.signal)
        : await this.crossChainToTokens(request.chainId, options.signal)
    const tokens =
      direction === 'from'
        ? normalizeFromTokenList(raw, request.chainId)
        : normalizeCrossChainToTokenList(raw, request.chainId)
    const rawCount =
      direction === 'from'
        ? Object.keys(raw as Record<string, unknown>).length
        : (raw as { tokens: unknown[] }).tokens.length
    if (tokens.length !== rawCount) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'tokens',
        direction === 'from'
          ? 'RHEA source catalog is incomplete'
          : 'RHEA destination catalog is incomplete'
      )
    }
    return tokens
  }

  private async request(
    path: string,
    stage: RheaSwapErrorStage,
    method: 'GET' | 'POST',
    options: RequestOptions
  ): Promise<unknown> {
    if (
      path.startsWith('/crosschain/swap/') &&
      isRecord(options.body) &&
      'confidentiality' in options.body
    ) {
      throw new RheaSwapHttpError('INVALID_REQUEST', stage, 'Confidential requests require 1Click')
    }
    const baseUrl = stage === 'tokens' ? RHEA_CATALOG_BASE_URL : this.baseUrl
    const url = new URL(`${baseUrl}${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const maxRetries = this.config.retry?.maxRetries ?? DEFAULT_RETRIES
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
      throw new RheaSwapHttpError('INVALID_REQUEST', stage, 'Invalid retry configuration')
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.requestOnce(url, stage, method, options)
      } catch (error) {
        const failure =
          error instanceof RheaSwapHttpError
            ? error
            : new RheaSwapHttpError('HTTP_ERROR', stage, 'Network request failed', true)
        if (
          !options.retryable ||
          !failure.retryable ||
          attempt >= maxRetries ||
          options.signal?.aborted ||
          // The tunnel cannot withdraw the request that timed out; another one would wait as
          // long again while the first may still be answered.
          (failure.code === 'REQUEST_TIMEOUT' &&
            isNymRoutedRequest({ url: url.toString(), method }))
        ) {
          throw failure
        }
        const baseDelay = this.config.retry?.baseDelayMs ?? 250
        const maxDelay = this.config.retry?.maxDelayMs ?? 2_000
        const jitter = this.config.retry?.jitter ?? true
        const exponential = Math.min(maxDelay, baseDelay * 2 ** attempt)
        const delay = jitter ? Math.min(maxDelay, exponential * (0.5 + Math.random())) : exponential
        await this.waitForRetry(delay, options.signal, stage)
      }
    }
  }

  private async requestOnce(
    url: URL,
    stage: RheaSwapErrorStage,
    method: 'GET' | 'POST',
    options: RequestOptions
  ): Promise<unknown> {
    if (options.signal?.aborted) {
      throw new RheaSwapHttpError('REQUEST_ABORTED', stage, 'Request aborted')
    }
    const timeoutMs = nymRequestTimeoutMs(
      { url: url.toString(), method },
      this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    )
    try {
      const response = await fetchWithTimeout(url.toString(), {
        ...jsonRequestInit(
          {
            method,
            signal: options.signal,
            ...(stage === 'tokens' ? { credentials: 'omit' } : {})
          },
          options.body,
          stage !== 'tokens' && this.config.apiKey
            ? { Authorization: `Bearer ${this.config.apiKey}` }
            : undefined
        ),
        fetcher: this.config.fetch,
        timeoutMs,
        maxBytes:
          stage === 'tokens' ? MAXIMUM_TOKEN_CATALOG_RESPONSE_BYTES : MAXIMUM_RESPONSE_BYTES,
        acceptHttpErrors: true
      })
      let payload: unknown
      const bytes = await response.arrayBuffer()
      try {
        payload = JSON.parse(new TextDecoder().decode(bytes))
      } catch {
        if (response.ok) {
          throw new RheaSwapHttpError(
            'INVALID_API_RESPONSE',
            stage,
            'RHEA Swap returned invalid JSON'
          )
        }
      }
      if (stage === 'quote') {
        const failure = classifyRheaQuoteFailure(payload, response.status, bytes.byteLength)
        if (failure) throw failure
      }
      const minimum = safeProviderMessage(payload)
      if (!response.ok) {
        const status = response.status
        const code =
          status === 401 || status === 403
            ? 'AUTH_FAILED'
            : status === 429
              ? 'RATE_LIMITED'
              : 'HTTP_ERROR'
        throw new RheaSwapHttpError(
          code,
          stage,
          minimum ??
            (code === 'AUTH_FAILED'
              ? 'RHEA Swap authorization failed'
              : code === 'RATE_LIMITED'
                ? 'RHEA Swap rate limited'
                : `RHEA Swap HTTP ${status}`),
          status === 429 || status >= 500
        )
      }
      if (
        !isRecord(payload) ||
        typeof payload.code !== 'number' ||
        (payload.msg !== undefined && typeof payload.msg !== 'string')
      ) {
        throw new RheaSwapHttpError(
          'INVALID_API_RESPONSE',
          stage,
          'RHEA Swap returned an invalid response'
        )
      }
      if (payload.code !== 0) {
        throw new RheaSwapHttpError('API_ERROR', stage, minimum ?? 'RHEA Swap request failed')
      }
      if (!('data' in payload)) {
        throw new RheaSwapHttpError(
          'INVALID_API_RESPONSE',
          stage,
          'RHEA Swap returned an invalid response'
        )
      }
      return payload.data
    } catch (error) {
      if (error instanceof RheaSwapHttpError) throw error
      if (options.signal?.aborted) {
        throw new RheaSwapHttpError('REQUEST_ABORTED', stage, 'Request aborted')
      }
      if (error instanceof FetchTimeoutError) {
        throw new RheaSwapHttpError('REQUEST_TIMEOUT', stage, error.message, true)
      }
      if (error instanceof FetchResponseTooLargeError) {
        throw new RheaSwapHttpError(
          'INVALID_API_RESPONSE',
          stage,
          'RHEA Swap response is too large'
        )
      }
      // The Nym tunnel could not carry the request. It is not retried: a retry waits on the
      // same tunnel as long again. A request that may have arrived and must not be repeated
      // keeps the generic failure its own flow handles.
      if (isNymTunnelError(error) && (options.retryable || isNymUnsentError(error))) {
        throw new RheaSwapHttpError('HTTP_ERROR', stage, NYM_BROADCAST_UNAVAILABLE_MESSAGE)
      }
      throw new RheaSwapHttpError('HTTP_ERROR', stage, 'Network request failed', true)
    }
  }

  private waitForRetry(
    delay: number,
    signal: AbortSignal | undefined,
    stage: RheaSwapErrorStage
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new RheaSwapHttpError('REQUEST_ABORTED', stage, 'Request aborted'))
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        reject(new RheaSwapHttpError('REQUEST_ABORTED', stage, 'Request aborted'))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, delay)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
