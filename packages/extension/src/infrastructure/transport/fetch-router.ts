import { PRIVATE_TRANSPORT } from '../../config/private-transport.ts'
import { readTransportRouting } from './preferences.ts'
import { waitForSharedPromise, withTimeout } from '../../lib/async-utils.ts'
import { FetchError } from '../../lib/fetch/errors.ts'
import { transportPrivateFetch } from './private-fetch-relay.ts'
import {
  classifyTransportRequest,
  isSubmissionKind,
  selectTransportProvider,
  type RequestPurpose
} from '@/core/transport/route-policy.ts'

export interface RequestTransport {
  readonly fetcher: typeof fetch
  readonly timeoutMs: number
  readonly submission: boolean
}

export type TransportResolver = typeof resolvePrivateTransport

export const resolveRequestTransport =
  PRIVATE_TRANSPORT.available && !('DedicatedWorkerGlobalScope' in globalThis)
    ? resolvePrivateTransport
    : undefined

async function requestBody(input: RequestInfo | URL, init: RequestInit): Promise<string | null> {
  const body = init.body
  if (typeof body === 'string') return body
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body)
  if (body instanceof Blob) return body.text()
  if (body != null || !(input instanceof Request) || !input.body) return null
  return input.clone().text()
}

async function decide(
  input: RequestInfo | URL,
  init: RequestInit,
  purpose?: RequestPurpose
): Promise<RequestTransport | null> {
  const url = input instanceof Request ? input.url : String(input)
  const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const bodyText = await requestBody(input, init)
  const decision = classifyTransportRequest({ url, method, bodyText, purpose })
  if (decision.route === 'direct') return null
  const providerId = selectTransportProvider(
    await readTransportRouting(),
    decision.group,
    decision.otherGroups
  )
  if (providerId === null) return null
  if (decision.unavailable) throw FetchError.transport('unsent')
  return {
    fetcher: (target, options) =>
      transportPrivateFetch(target, options, { providerId, kind: decision.kind }),
    timeoutMs: PRIVATE_TRANSPORT.relayTimeoutMs,
    submission: isSubmissionKind(decision.kind)
  }
}

async function resolvePrivateTransport(
  input: RequestInfo | URL,
  init: RequestInit,
  purpose?: RequestPurpose,
  signal?: AbortSignal | null
) {
  signal?.throwIfAborted()
  try {
    const pending = withTimeout(decide(input, init, purpose), PRIVATE_TRANSPORT.workerModeTimeoutMs)
    return await (signal ? waitForSharedPromise(pending, signal) : pending)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof FetchError) throw error
    throw FetchError.transport('unsent', { cause: error })
  }
}
