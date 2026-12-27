import { BROADCAST_POLICY } from '@/config/rpc-endpoints'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { readTransportRouting } from '@/infrastructure/transport/preferences'
import { selectTransportProvider } from '@/core/transport/route-policy'
import { waitForSharedPromise, withTimeout } from '@/lib/async-utils'
import { FetchError } from '@/lib/fetch/errors'

interface BroadcastOptions<Endpoint> {
  readonly signal?: AbortSignal
  readonly url: (endpoint: Endpoint) => string
  readonly isRejection?: (error: unknown) => boolean
}

function selectBroadcastEndpoints<Endpoint>(
  endpoints: readonly Endpoint[],
  url: (endpoint: Endpoint) => string
): Endpoint[] {
  const { maxEndpoints } = BROADCAST_POLICY
  const hosts = new Set<string>()
  const providers = new Map<string, Endpoint>()
  const alternates: Endpoint[] = []
  for (const endpoint of endpoints) {
    const host = new URL(url(endpoint)).hostname.replace(/\.$/, '')
    if (hosts.has(host)) continue
    hosts.add(host)
    const provider = /^[\d.]+$/.test(host) ? host : host.split('.').slice(-2).join('.')
    if (providers.has(provider)) alternates.push(endpoint)
    else providers.set(provider, endpoint)
    if (providers.size === maxEndpoints) break
  }
  return [...providers.values(), ...alternates].slice(0, maxEndpoints)
}

async function usesPrivateBroadcast(signal?: AbortSignal): Promise<boolean> {
  if (!PRIVATE_TRANSPORT.available) return false
  try {
    const routing = withTimeout(readTransportRouting(), PRIVATE_TRANSPORT.workerModeTimeoutMs)
    const mode = await (signal ? waitForSharedPromise(routing, signal) : routing)
    return selectTransportProvider(mode, 'broadcast') !== null
  } catch (cause) {
    signal?.throwIfAborted()
    throw FetchError.transport('unsent', { cause })
  }
}

export async function broadcastTransaction<Endpoint, Result>(
  endpoints: readonly Endpoint[],
  submit: (endpoint: Endpoint, signal: AbortSignal) => Promise<Result>,
  options: BroadcastOptions<Endpoint>
): Promise<Result> {
  const { signal, url, isRejection } = options
  signal?.throwIfAborted()
  if (!endpoints.length) throw new Error('No broadcast endpoints available')
  const candidates = selectBroadcastEndpoints(endpoints, url)
  const single = candidates.length === 1 || (await usesPrivateBroadcast(signal))
  signal?.throwIfAborted()
  if (single) return submit(candidates[0], signal ?? new AbortController().signal)

  const controller = new AbortController()
  const attemptSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  try {
    const accepted = Promise.any(candidates.map(async endpoint => submit(endpoint, attemptSignal)))
    return await (signal ? waitForSharedPromise(accepted, signal) : accepted)
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof AggregateError)) throw error
    throw error.errors.find(failure => !isRejection?.(failure)) ?? error.errors[0]
  } finally {
    controller.abort()
  }
}
