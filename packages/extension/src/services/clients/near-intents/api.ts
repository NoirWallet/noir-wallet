import { ONE_CLICK_TOKEN_CATALOG_URL } from '@/config/intents'
import type { OneClickOrder, OneClickViewer } from './types'
import {
  FetchHttpError,
  fetchArrayBufferWithTimeout,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  jsonRequestInit
} from '@/lib/fetch-utils'
import { assertMainnetProtocolFeature } from '@/lib/runtime-network'
import {
  INTENTS_API_BASE,
  QUOTE_MAX_BYTES,
  QUOTE_TIMEOUT_MS,
  STATUS_AUTH_CHALLENGE_PATH,
  STATUS_AUTH_VERIFY_PATH,
  STATUS_MAX_BYTES,
  STATUS_OWNER_PATH,
  STATUS_TIMEOUT_MS,
  TOKEN_CATALOG_MAX_BYTES
} from './constants'
import type { TokenCatalogRequestOptions, TokenCatalogResponse } from './types'

type StatusRequester = typeof fetchJsonWithTimeout

async function requestStatus(
  request: StatusRequester,
  url: URL,
  init: RequestInit
): Promise<unknown> {
  try {
    return await request(url, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      maxBytes: STATUS_MAX_BYTES,
      timeoutMs: STATUS_TIMEOUT_MS
    })
  } catch (error) {
    if (error instanceof FetchHttpError) throw new FetchHttpError(error.status, '')
    throw error
  }
}

export async function postExactQuote(body: object, signal?: AbortSignal): Promise<unknown> {
  assertMainnetProtocolFeature('Swap')
  const response = await fetchWithTimeout(`${INTENTS_API_BASE}/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: QUOTE_TIMEOUT_MS,
    maxBytes: QUOTE_MAX_BYTES,
    signal
  })
  return response.json() as unknown
}

export function postQuote<Result>(
  endpoint: string,
  body: unknown,
  request: (url: string, init: RequestInit) => Promise<Result>,
  signal?: AbortSignal
): Promise<Result> {
  return request(`${endpoint}/quote`, jsonRequestInit({ method: 'POST', signal }, body))
}

export function challengeStatus(
  endpoint: string,
  viewer: OneClickViewer,
  request: StatusRequester = fetchJsonWithTimeout
): Promise<unknown> {
  return requestStatus(
    request,
    new URL(STATUS_AUTH_CHALLENGE_PATH, endpoint),
    jsonRequestInit(
      { method: 'POST' },
      { chainFamily: viewer.chainFamily, walletAddress: viewer.walletAddress }
    )
  )
}

export function verifyStatus(
  endpoint: string,
  challengeId: string,
  proof: Record<string, string>,
  request: StatusRequester = fetchJsonWithTimeout
): Promise<unknown> {
  return requestStatus(
    request,
    new URL(STATUS_AUTH_VERIFY_PATH, endpoint),
    jsonRequestInit({ method: 'POST' }, { challengeId, proof })
  )
}

export function queryOwnerStatus(
  endpoint: string,
  token: string,
  order: OneClickOrder,
  signal?: AbortSignal,
  request: StatusRequester = fetchJsonWithTimeout
): Promise<unknown> {
  const query = new URL(`${endpoint}${STATUS_OWNER_PATH}`)
  query.searchParams.set('depositAddress', order.depositAddress)
  if (order.depositMemo !== undefined) query.searchParams.set('depositMemo', order.depositMemo)
  return requestStatus(request, query, { headers: { Authorization: `Bearer ${token}` }, signal })
}

export async function fetchTokenCatalog(
  options: TokenCatalogRequestOptions = {}
): Promise<TokenCatalogResponse> {
  const bytes = await fetchArrayBufferWithTimeout(ONE_CLICK_TOKEN_CATALOG_URL, {
    method: 'GET',
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes ?? TOKEN_CATALOG_MAX_BYTES,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })
  return { value: JSON.parse(new TextDecoder().decode(bytes)), byteLength: bytes.byteLength }
}
