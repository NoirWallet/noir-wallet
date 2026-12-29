/**
 * Requests that must leave through the private tunnel. Extension pages ask the background, which
 * forwards to the offscreen document that owns the tunnel. A failure is returned to the
 * caller; nothing falls back to a direct request.
 */

import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import { transportProvider } from '@/config/private-transport'
import { waitForSharedPromise } from '@/lib/async-utils'
import { FetchError } from '../../lib/fetch/errors.ts'
import {
  parseTransportDestinationContext,
  TRANSPORT_UNAVAILABLE_ERROR,
  type TransportDestinationContext
} from '@/core/transport/protocol'
import {
  isSubmissionKind,
  isTransportRequestKind,
  type TransportRequestKind
} from '@/core/transport/route-policy'

export const TRANSPORT_PRIVATE_FETCH_MESSAGE = 'TRANSPORT_PRIVATE_FETCH'
export const TRANSPORT_PRIVATE_FETCH_OFFSCREEN_MESSAGE = 'TRANSPORT_PRIVATE_FETCH_OFFSCREEN'

const RELAY_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
type TransportRelayMethod = (typeof RELAY_METHODS)[number]

// Runtime messages are JSON, so a body crosses contexts as text or as base64 characters. The
// bound leaves room for the largest request the wallet sends, a 2 MB raw transaction in hex.
const MAX_REQUEST_BODY_CHARS = 4 * 1024 * 1024
const MAX_HEADERS = 64

export interface TransportRelayRequest {
  providerId: string
  url: string
  method: TransportRelayMethod
  headers: [string, string][]
  bodyText: string | null
  /** A body that is not UTF-8 text; `bodyText` is then empty. */
  bodyBase64?: string
  kind: TransportRequestKind
  /**
   * Added by the background for a request a user is waiting on, so the tunnel's host can judge
   * a destination that stays silent.
   */
  destination?: TransportDestinationContext
}

export interface TransportRelayResponse {
  status: number
  statusText: string
  headers: [string, string][]
  bodyText: string
  /** A body that is not UTF-8 text; `bodyText` is then empty. */
  bodyBase64?: string
}

export type TransportRelayReply =
  | { ok: true; response: TransportRelayResponse }
  | { ok: false; error: string }

function isStringPair(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'string'
  )
}

function isRelayMethod(value: unknown): value is TransportRelayMethod {
  return typeof value === 'string' && (RELAY_METHODS as readonly string[]).includes(value)
}

/**
 * Splits body bytes into the relay's two body fields. Valid UTF-8 travels as text, which
 * decodes back to the same bytes; anything else (gRPC-web frames) travels as base64.
 */
export function encodeTransportRelayBody(bytes: Uint8Array): {
  bodyText: string
  bodyBase64?: string
} {
  try {
    return { bodyText: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  } catch {
    return { bodyText: '', bodyBase64: bytesToBase64(bytes) }
  }
}

export function decodeTransportRelayBody(body: {
  bodyText: string | null
  bodyBase64?: string
}): Uint8Array<ArrayBuffer> | null {
  if (body.bodyBase64 !== undefined) return new Uint8Array(base64ToBytes(body.bodyBase64))
  return body.bodyText === null ? null : new TextEncoder().encode(body.bodyText)
}

function parseTransportRelayRequest(value: unknown): TransportRelayRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid private request')
  }
  const { providerId, url, method, headers, bodyText, bodyBase64, kind, destination } =
    value as Record<string, unknown>
  if (typeof providerId !== 'string' || !transportProvider(providerId))
    throw new Error(TRANSPORT_UNAVAILABLE_ERROR)
  if (typeof url !== 'string' || new URL(url).protocol !== 'https:') {
    throw new Error('Private requests must use HTTPS')
  }
  if (!isRelayMethod(method)) throw new Error('Invalid private request method')
  if (!Array.isArray(headers) || headers.length > MAX_HEADERS || !headers.every(isStringPair)) {
    throw new Error('Invalid private request headers')
  }
  if (
    bodyText !== null &&
    (typeof bodyText !== 'string' || bodyText.length > MAX_REQUEST_BODY_CHARS)
  ) {
    throw new Error('Invalid private request body')
  }
  if (!isTransportRequestKind(kind)) throw new Error('Invalid private request kind')
  const request: TransportRelayRequest = {
    kind,
    providerId,
    url,
    method,
    headers: headers.map(([name, v]) => [name, v]),
    bodyText
  }
  if (bodyBase64 !== undefined) {
    if (
      bodyText !== '' ||
      typeof bodyBase64 !== 'string' ||
      bodyBase64.length > MAX_REQUEST_BODY_CHARS
    ) {
      throw new Error('Invalid private request body')
    }
    request.bodyBase64 = bodyBase64
  }
  if (destination !== undefined) {
    request.destination = parseTransportDestinationContext(destination)
  }
  return request
}

function parseTransportRelayReply(value: unknown): TransportRelayResponse {
  if (!value || typeof value !== 'object') throw new Error('Private network unavailable')
  const reply = value as Partial<TransportRelayReply> & {
    response?: Partial<TransportRelayResponse>
  }
  if (reply.ok !== true) {
    throw new Error(
      typeof (reply as { error?: unknown }).error === 'string'
        ? (reply as { error: string }).error
        : 'Private network unavailable'
    )
  }
  const response = reply.response
  if (
    !response ||
    typeof response.status !== 'number' ||
    !Number.isInteger(response.status) ||
    response.status < 200 ||
    response.status > 599 ||
    typeof response.statusText !== 'string' ||
    !Array.isArray(response.headers) ||
    !response.headers.every(isStringPair) ||
    typeof response.bodyText !== 'string' ||
    (response.bodyBase64 !== undefined && typeof response.bodyBase64 !== 'string')
  ) {
    throw new Error('Invalid private network response')
  }
  return response as TransportRelayResponse
}

type Relay = (
  request: TransportRelayRequest,
  signal: AbortSignal
) => Promise<TransportRelayResponse>

let relay: Relay = (request, signal) =>
  sendTransportRelayMessage(TRANSPORT_PRIVATE_FETCH_MESSAGE, request, signal)

/** The background replaces the page relay with a direct hand-off to the offscreen document. */
export function setTransportPrivateFetchRelay(next: Relay): void {
  relay = next
}

export async function sendTransportRelayMessage(
  type: typeof TRANSPORT_PRIVATE_FETCH_MESSAGE | typeof TRANSPORT_PRIVATE_FETCH_OFFSCREEN_MESSAGE,
  request: TransportRelayRequest,
  signal: AbortSignal
): Promise<TransportRelayResponse> {
  signal.throwIfAborted()
  const id = crypto.randomUUID()
  const cancel = () => {
    void chrome.runtime.sendMessage({ type, id, cancel: true }).catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const pending = chrome.runtime.sendMessage({ type, id, request })
    return parseTransportRelayReply(await waitForSharedPromise(pending, signal))
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

const pendingRelays = new Map<string, AbortController>()

export async function handleTransportRelayMessage(
  message: Record<string, unknown>,
  forward: Relay
): Promise<TransportRelayReply | null> {
  const { id } = message
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) {
    return { ok: false, error: 'Invalid private request id' }
  }
  if (message.cancel === true) {
    pendingRelays.get(id)?.abort()
    return null
  }
  if (pendingRelays.has(id)) return { ok: false, error: 'Duplicate private request' }
  const controller = new AbortController()
  pendingRelays.set(id, controller)
  try {
    const request = parseTransportRelayRequest(message.request)
    return { ok: true, response: await forward(request, controller.signal) }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Private network unavailable'
    }
  } finally {
    pendingRelays.delete(id)
  }
}

const NULL_BODY_STATUSES = new Set([204, 205, 304])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * A fetch for requests that must leave through the private tunnel, so callers keep their own HTTP
 * status, size, and timeout handling.
 */
export async function transportPrivateFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  route: Pick<TransportRelayRequest, 'providerId' | 'kind'>
): Promise<Response> {
  // Normalizes the method, headers and body exactly as the platform fetch would send them.
  const request = new Request(input, init)
  const signal = request.signal
  if (!isRelayMethod(request.method)) {
    throw FetchError.transport('unsent')
  }
  const submission = isSubmissionKind(route.kind)
  try {
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer())
    signal.throwIfAborted()
    const response = await relay(
      {
        url: request.url,
        method: request.method,
        headers: [...request.headers],
        ...(body === null ? { bodyText: null } : encodeTransportRelayBody(body)),
        ...route
      },
      signal
    )
    if (request.redirect === 'error' && REDIRECT_STATUSES.has(response.status)) {
      throw new TypeError('Unexpected redirect')
    }
    return new Response(
      NULL_BODY_STATUSES.has(response.status) ? null : decodeTransportRelayBody(response),
      { status: response.status, statusText: response.statusText, headers: response.headers }
    )
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw FetchError.transport(
      error instanceof Error && error.message.startsWith(TRANSPORT_UNAVAILABLE_ERROR)
        ? 'unsent'
        : 'unknown',
      { cause: error, submission }
    )
  }
}
