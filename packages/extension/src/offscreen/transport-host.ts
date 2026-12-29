import { PRIVATE_TRANSPORT, transportProvider } from '@/config/private-transport'
import {
  isTransportSession,
  TRANSPORT_RESET_MESSAGE as RESET_MESSAGE,
  TRANSPORT_TUNNEL_PORT_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  type TransportDestinationContext,
  type TransportFetchRequest,
  type TransportFetchResponse,
  type TransportTunnelCommand,
  type TransportTunnelReply
} from '@/core/transport/protocol'
import { createTransportPrewarmTrigger } from '@/core/transport/prewarm'
import {
  decodeTransportRelayBody,
  encodeTransportRelayBody,
  type TransportRelayRequest,
  type TransportRelayResponse
} from '@/infrastructure/transport/private-fetch-relay'
import {
  needsProvenDestination,
  isUserAwaitedTransportKind,
  TRANSPORT_KIND_GROUPS,
  type TransportRequestKind
} from '@/core/transport/route-policy'
import {
  createTransportTunnelStatusReporter,
  TRANSPORT_TUNNEL_STATUS_MESSAGE
} from '@/core/transport/tunnel-status'
import {
  TransportTunnelSupervisor,
  type TransportTunnelLink,
  type TransportTunnelWait
} from '@/infrastructure/transport/tunnel-supervisor'
import {
  readTransportPrewarmOriginsFromBackground,
  readTransportRoutingFromBackground
} from '@/infrastructure/transport/preferences'
import { withTimeout } from '@/lib/async-utils'

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

function debug(message: string): void {
  if (__DEBUG_LOGS__) console.info(`[TransportTunnel] ${message}`)
}

const failedSetups = new Set<string>()

function createFrameLink(
  element: HTMLIFrameElement,
  port: MessagePort,
  providerId: string
): TransportTunnelLink {
  const pending = new Map<number, (reply: TransportTunnelReply) => void>()
  let nextId = 1
  let closed = false
  port.onmessage = (event: MessageEvent<TransportTunnelReply>) => {
    pending.get(event.data.id)?.(event.data)
  }

  async function command(
    body: DistributiveOmit<TransportTunnelCommand, 'id'>,
    timeoutMs: number
  ): Promise<TransportFetchResponse | undefined> {
    if (closed) throw new Error(RESET_MESSAGE)
    const id = nextId++
    const reply = await withTimeout(
      new Promise<TransportTunnelReply>(resolve => {
        pending.set(id, resolve)
        port.postMessage({ ...body, id } as TransportTunnelCommand)
      }),
      timeoutMs,
      `Private tunnel ${body.kind}`
    ).finally(() => pending.delete(id))
    if (!reply.ok) throw new Error(reply.error)
    return reply.response
  }

  return {
    async setup(timeoutMs) {
      try {
        const session: unknown = await withTimeout(
          chrome.runtime.sendMessage({
            type: 'GET_TRANSPORT_SESSION',
            providerId,
            reset: failedSetups.has(providerId)
          }),
          PRIVATE_TRANSPORT.workerModeTimeoutMs,
          'Private tunnel session'
        )
        if (!isTransportSession(session)) throw new Error(TRANSPORT_UNAVAILABLE_ERROR)
        await command({ kind: 'setup', session }, timeoutMs)
        failedSetups.delete(providerId)
      } catch (error) {
        if (!closed) failedSetups.add(providerId)
        throw error
      }
    },
    async fetch(request, timeoutMs) {
      const response = await command({ kind: 'fetch', request }, timeoutMs)
      if (!response) throw new Error('Private tunnel returned no response')
      return response
    },
    isAlive: () => !closed && element.isConnected,
    close() {
      if (closed) return
      closed = true
      for (const resolve of pending.values()) {
        resolve({ id: -1, ok: false, error: RESET_MESSAGE })
      }
      pending.clear()
      port.close()
      // Removing the document terminates its tunnel Worker and the gateway connection.
      element.remove()
    }
  }
}

/**
 * Loads the tunnel page in an iframe, so a tunnel that connected to an unusable exit can be
 * discarded and rebuilt without touching the Zcash Worker.
 */
async function openTunnelFrame(providerId: string, page: string): Promise<TransportTunnelLink> {
  const element = document.createElement('iframe')
  element.hidden = true
  element.src = chrome.runtime.getURL(page)
  return withTimeout(
    new Promise<TransportTunnelLink>((resolve, reject) => {
      element.addEventListener('error', () => reject(new Error('Tunnel page failed to load')))
      element.addEventListener('load', () => {
        const channel = new MessageChannel()
        element.contentWindow?.postMessage(
          { type: TRANSPORT_TUNNEL_PORT_MESSAGE },
          location.origin,
          [channel.port2]
        )
        resolve(createFrameLink(element, channel.port1, providerId))
      })
      document.body.append(element)
    }),
    PRIVATE_TRANSPORT.tunnelSetupTimeoutMs,
    'Private tunnel page'
  ).catch(error => {
    element.remove()
    throw error
  })
}

let active: { providerId: string; host: TransportTunnelSupervisor } | undefined

function hostFor(providerId: string): TransportTunnelSupervisor {
  const provider = transportProvider(providerId)
  if (!provider) throw new Error(TRANSPORT_UNAVAILABLE_ERROR)
  if (active?.providerId === providerId) return active.host
  if (active) closeTransportTunnel()
  const host = new TransportTunnelSupervisor({
    openLink: () => openTunnelFrame(providerId, provider.page),
    now: () => performance.now(),
    setupTimeoutMs: PRIVATE_TRANSPORT.tunnelSetupTimeoutMs,
    healthCheckTimeoutMs: PRIVATE_TRANSPORT.healthCheckTimeoutMs,
    recheckTimeoutMs: PRIVATE_TRANSPORT.recheckTimeoutMs,
    healthFreshMs: PRIVATE_TRANSPORT.healthFreshMs,
    rejectionMemoryMs: PRIVATE_TRANSPORT.destinationRejectionMemoryMs,
    idleCloseMs: PRIVATE_TRANSPORT.idleCloseMs,
    fetchTimeoutMs: PRIVATE_TRANSPORT.fetchTimeoutMs,
    maxBuildAttempts: PRIVATE_TRANSPORT.maxTunnelBuildAttempts,
    log: debug
  })
  active = { providerId, host }
  return host
}

export async function refreshTransportTunnel(origins: readonly string[] = []): Promise<void> {
  const previous = active
  const routing = await readTransportRoutingFromBackground()
  if (previous !== active) return
  if (!routing.enabled || (active && active.providerId !== routing.providerId))
    closeTransportTunnel()
  if (origins.length && routing.enabled) await hostFor(routing.providerId).prewarm(origins)
}

/** Readies the tunnel while a send is being prepared; a no-op while private routing is off. */
export const prewarmTransportTunnelForSend = createTransportPrewarmTrigger({
  now: () => performance.now(),
  minIntervalMs: PRIVATE_TRANSPORT.prewarmIntervalMs,
  loadOrigins: readTransportPrewarmOriginsFromBackground,
  prewarm: refreshTransportTunnel
})

/** Tells the wallet's pages, by way of the background, how the requests users wait on fare. */
const tunnelStatus = createTransportTunnelStatusReporter({
  now: () => Date.now(),
  publish: status => {
    // Nobody listens while the service worker restarts; the next change reports again.
    void chrome.runtime
      .sendMessage({ type: TRANSPORT_TUNNEL_STATUS_MESSAGE, ...status })
      .catch(() => undefined)
  }
})

/**
 * Sends a request and, when a user is waiting on its kind, follows it for the pages' notice.
 * An estimate or quote also gives up on a tunnel that is not ready in time. `destination` comes
 * with a request whose caller has no other destination to turn to: a destination that stays
 * silent is then judged, so the notice can tell it from a tunnel that does not work.
 */
export async function sendThroughTunnel(
  request: TransportFetchRequest,
  withdrawn: AbortSignal,
  providerId: string,
  kind: TransportRequestKind,
  destination?: TransportDestinationContext
): Promise<TransportFetchResponse> {
  if (active?.providerId !== providerId) {
    const previous = active
    const routing = await readTransportRoutingFromBackground().catch(() => null)
    if (
      !routing?.enabled ||
      routing.providerId !== providerId ||
      (active !== previous && active?.providerId !== providerId)
    ) {
      throw new Error(TRANSPORT_UNAVAILABLE_ERROR)
    }
  }
  withdrawn.throwIfAborted()
  const proveFirst = needsProvenDestination(kind)
  const host = hostFor(providerId)
  if (!isUserAwaitedTransportKind(kind)) {
    return host.fetch(request, withdrawn, proveFirst)
  }
  const estimate = TRANSPORT_KIND_GROUPS[kind] === 'estimate'
  return tunnelStatus.track(
    sent => {
      const wait: TransportTunnelWait = { onSent: sent }
      // The Zcash Worker bounds its own fee quote and withdraws it.
      if (estimate && kind !== 'feeQuote') wait.limitMs = PRIVATE_TRANSPORT.estimateTunnelWaitMs
      if (destination) {
        wait.judge = {
          limitMs: PRIVATE_TRANSPORT.destinationAnswerLimitMs,
          comparisonDelayMs: PRIVATE_TRANSPORT.destinationComparisonDelayMs,
          graceMs: PRIVATE_TRANSPORT.destinationGraceMs,
          controls: destination.controls
        }
      }
      return host.fetch(request, withdrawn, proveFirst, wait)
    },
    estimate,
    destination && { chainId: destination.chainId }
  )
}

/** Drops the tunnel and its record, when the user turns private routing off. */
export function closeTransportTunnel(): void {
  active?.host.close()
  active = undefined
  tunnelStatus.reset()
}

export async function transportTunnelRelayFetch(
  request: TransportRelayRequest,
  signal: AbortSignal
): Promise<TransportRelayResponse> {
  const tunnelRequest: TransportFetchRequest = {
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: decodeTransportRelayBody(request)
  }
  const response = await sendThroughTunnel(
    tunnelRequest,
    signal,
    request.providerId,
    request.kind,
    request.destination
  )
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    ...encodeTransportRelayBody(response.body)
  }
}
