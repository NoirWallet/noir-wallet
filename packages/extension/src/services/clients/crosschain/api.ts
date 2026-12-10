import { RHEA_CATALOG_BASE_URL } from '@/services/clients/near-intents/constants'
import { NYM_BROADCAST_UNAVAILABLE_MESSAGE } from '@/core/nym/failure-message'
import { isNymTunnelError, isNymUnsentError } from '@/core/nym/private-fetch-relay'
import { isNymRoutedRequest, nymRequestTimeoutMs } from '@/core/nym/routing-state'
import {
  FetchResponseTooLargeError,
  FetchTimeoutError,
  fetchWithTimeout,
  jsonRequestInit
} from '@/lib/fetch-utils'
import {
  getRheaSwapMinimumAmountMessage,
  RheaSwapHttpError,
  type RheaSwapErrorStage
} from '@/services/clients/crosschain/error'
import { RHEA_SWAP_API_BASE } from '@/services/clients/near-intents/constants'
import {
  CROSSCHAIN_SWAP_PATH_PREFIX,
  DEFAULT_RETRIES,
  DEFAULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  MAXIMUM_RESPONSE_BYTES,
  MAXIMUM_TOKEN_CATALOG_RESPONSE_BYTES,
  SWAP_BUILD_PATH,
  SWAP_ORDER_STATUS_PATH,
  SWAP_ORDER_SUBMIT_PATH,
  SWAP_QUOTE_PATH,
  SWAP_REPORT_PATH
} from './constants'
import { classifyRheaQuoteFailure } from './quote-failure'
import type { CrosschainRequestOptions } from './types'

const SWAP_API_BASE = RHEA_SWAP_API_BASE.replace(/\/$/, '')

interface CrosschainCall extends CrosschainRequestOptions {
  query?: Record<string, string | number | undefined>
  body?: unknown
  retryable?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeProviderMessage(value: unknown): string | null {
  if (!isRecord(value)) return null
  const message = typeof value.msg === 'string' ? value.msg : ''
  return getRheaSwapMinimumAmountMessage(message)
}

export function postSwapQuote(
  body: unknown,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(SWAP_API_BASE, SWAP_QUOTE_PATH, 'quote', 'POST', {
    ...options,
    body,
    retryable: true
  })
}

export function postSwapBuild(
  body: unknown,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(SWAP_API_BASE, SWAP_BUILD_PATH, 'build', 'POST', { ...options, body })
}

export function postSwapOrder(
  body: unknown,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(SWAP_API_BASE, SWAP_ORDER_SUBMIT_PATH, 'submit', 'POST', { ...options, body })
}

export function postSwapReport(
  body: unknown,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(SWAP_API_BASE, SWAP_REPORT_PATH, 'report', 'POST', { ...options, body })
}

export function querySwapOrderStatus(
  query: Record<string, string | number | undefined>,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(SWAP_API_BASE, SWAP_ORDER_STATUS_PATH, 'status', 'GET', {
    ...options,
    query,
    retryable: true
  })
}

export function fetchFromTokens(
  chainId: number,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(RHEA_CATALOG_BASE_URL, `/get_chain_prices/${chainId}.json`, 'tokens', 'GET', {
    ...options,
    retryable: true
  })
}

export function fetchCrossChainToTokens(
  chainId: number,
  options: CrosschainRequestOptions = {}
): Promise<unknown> {
  return request(RHEA_CATALOG_BASE_URL, `/supported_to_tokens/${chainId}.json`, 'tokens', 'GET', {
    ...options,
    retryable: true
  })
}

async function request(
  baseUrl: string,
  path: string,
  stage: RheaSwapErrorStage,
  method: 'GET' | 'POST',
  options: CrosschainCall
): Promise<unknown> {
  if (
    path.startsWith(CROSSCHAIN_SWAP_PATH_PREFIX) &&
    isRecord(options.body) &&
    'confidentiality' in options.body
  ) {
    throw new RheaSwapHttpError(
      'INVALID_REQUEST',
      stage,
      'Confidential requests require Near Intents'
    )
  }
  const url = new URL(`${baseUrl}${path}`)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  const maxRetries = options.retry?.maxRetries ?? DEFAULT_RETRIES
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new RheaSwapHttpError('INVALID_REQUEST', stage, 'Invalid retry configuration')
  }
  return requestWithRetry(url, stage, method, options, maxRetries)
}

async function requestWithRetry(
  url: URL,
  stage: RheaSwapErrorStage,
  method: 'GET' | 'POST',
  options: CrosschainCall,
  maxRetries: number
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce(url, stage, method, options)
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
        (failure.code === 'REQUEST_TIMEOUT' && isNymRoutedRequest({ url: url.toString(), method }))
      ) {
        throw failure
      }
      const baseDelay = options.retry?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
      const maxDelay = options.retry?.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS
      const jitter = options.retry?.jitter ?? true
      const exponential = Math.min(maxDelay, baseDelay * 2 ** attempt)
      const delay = jitter ? Math.min(maxDelay, exponential * (0.5 + Math.random())) : exponential
      await waitForRetry(delay, options.signal, stage)
    }
  }
}

async function requestOnce(
  url: URL,
  stage: RheaSwapErrorStage,
  method: 'GET' | 'POST',
  options: CrosschainCall
): Promise<unknown> {
  if (options.signal?.aborted) {
    throw new RheaSwapHttpError('REQUEST_ABORTED', stage, 'Request aborted')
  }
  const timeoutMs = nymRequestTimeoutMs(
    { url: url.toString(), method },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS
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
        stage !== 'tokens' && options.apiKey
          ? { Authorization: `Bearer ${options.apiKey}` }
          : undefined
      ),
      fetcher: options.fetch,
      timeoutMs,
      maxBytes: stage === 'tokens' ? MAXIMUM_TOKEN_CATALOG_RESPONSE_BYTES : MAXIMUM_RESPONSE_BYTES,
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
      throw new RheaSwapHttpError('INVALID_API_RESPONSE', stage, 'RHEA Swap response is too large')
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

function waitForRetry(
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
