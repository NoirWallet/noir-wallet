/** Message shapes and routing rules shared by the Zcash Worker, the offscreen host and the tunnel page. */

export const TRANSPORT_PRIVATE_BROADCAST_PORT_MESSAGE = 'TRANSPORT_PRIVATE_BROADCAST_PORT'
export const TRANSPORT_TUNNEL_PORT_MESSAGE = 'TRANSPORT_TUNNEL_PORT'
export const TRANSPORT_RESET_MESSAGE = 'Private broadcast network was reset'

// The two ways a private request fails. The text survives the WASM's error wrapping, so
// the wallet can word its failure message accordingly.

/** The request never entered the tunnel. */
export const TRANSPORT_UNAVAILABLE_ERROR = 'Private broadcast network unavailable'
/** The request entered the tunnel and no answer came back; the destination may have it. */
export const TRANSPORT_INCOMPLETE_ERROR = 'Private broadcast did not complete'

/**
 * A provider's wording for a destination that turned the tunnel's connection down itself, for
 * example a server that speaks no protocol the tunnel does. Its answer came back through the
 * exit, so the tunnel works, another exit would be told the same, and nothing was sent.
 */
export const TRANSPORT_DESTINATION_REJECTED_ERROR =
  'Private broadcast destination rejected the connection'

export function isTransportDestinationRejection(error: unknown): boolean {
  return error instanceof Error && error.message.includes(TRANSPORT_DESTINATION_REJECTED_ERROR)
}

/**
 * A destination that stayed silent while the same tunnel carried the answer of another one it
 * was compared with. The tunnel works and this destination cannot be reached through it, for
 * example because the network's exits may not connect to its address.
 */
export const TRANSPORT_DESTINATION_UNREACHABLE_ERROR =
  'Private broadcast destination did not answer through the tunnel'

const DESTINATION_FAILURES = [
  TRANSPORT_DESTINATION_REJECTED_ERROR,
  TRANSPORT_DESTINATION_UNREACHABLE_ERROR
] as const

/**
 * The wording of a failure that is the destination's while the tunnel works, or null for any
 * other failure. Another destination is the remedy, not another tunnel.
 */
export function transportDestinationFailure(error: unknown): string | null {
  if (!(error instanceof Error)) return null
  return DESTINATION_FAILURES.find(wording => error.message.includes(wording)) ?? null
}

/**
 * More controls than are asked at once: the tunnel's host passes over those it has itself set
 * aside, such as the node a user just switched away from.
 */
const MAX_DESTINATION_CONTROLS = 4

/**
 * What the tunnel's host is told about a destination a user is waiting on, so it can judge a
 * silence: the chain whose RPC node the destination is, if any, and other destinations that
 * answer through a working tunnel.
 */
export interface TransportDestinationContext {
  readonly chainId: string | null
  readonly controls: readonly string[]
}

export function isTransportDestinationChainId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^[A-Za-z0-9:_-]{1,64}$/.test(value))
}

export function parseTransportDestinationContext(value: unknown): TransportDestinationContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid private request destination')
  }
  const { chainId, controls } = value as Record<string, unknown>
  if (!isTransportDestinationChainId(chainId) || !Array.isArray(controls)) {
    throw new Error('Invalid private request destination')
  }
  return {
    chainId,
    controls: transportPrewarmOrigins(controls).slice(0, MAX_DESTINATION_CONTROLS)
  }
}

/** One chain's RPC nodes: the built-in pool with the nodes the user selected or saved. */
export interface TransportDestinationChain {
  readonly chainId: string
  readonly urls: readonly string[]
}

/** The longest path of `nodeUrl` that `url` lies under, or -1 when it is another node's URL. */
function nodePathMatch(url: URL, nodeUrl: string): number {
  let node: URL
  try {
    node = new URL(nodeUrl)
  } catch {
    return -1
  }
  if (node.origin !== url.origin) return -1
  const base = node.pathname.replace(/\/+$/, '')
  return url.pathname === base || url.pathname.startsWith(`${base}/`) ? base.length : -1
}

/**
 * Names the chain whose RPC node `url` addresses and picks the destinations to compare it with:
 * other nodes of that chain, since one of them answering also shows that switching nodes
 * helps. A chain with no other node, and a service that is no chain's node, are compared with
 * `fallbackControls`.
 */
export function describeTransportDestination(
  url: string,
  chains: readonly TransportDestinationChain[],
  fallbackControls: readonly string[]
): TransportDestinationContext {
  let destination: URL
  try {
    destination = new URL(url)
  } catch {
    return { chainId: null, controls: [] }
  }
  let match: { chain: TransportDestinationChain; length: number } | null = null
  for (const chain of chains) {
    for (const nodeUrl of chain.urls) {
      const length = nodePathMatch(destination, nodeUrl)
      if (length > (match?.length ?? -1)) match = { chain, length }
    }
  }
  const others = (candidates: readonly string[]) =>
    transportPrewarmOrigins(candidates)
      .filter(origin => origin !== destination.origin)
      .slice(0, MAX_DESTINATION_CONTROLS)
  const sameChain = match ? others(match.chain.urls) : []
  return {
    chainId: match?.chain.chainId ?? null,
    controls: sameChain.length ? sameChain : others(fallbackControls)
  }
}

export interface TransportFetchRequest {
  url: string
  method: string
  headers: [string, string][]
  body: Uint8Array<ArrayBuffer> | null
}

export interface TransportFetchResponse {
  status: number
  statusText: string
  headers: [string, string][]
  body: Uint8Array<ArrayBuffer>
}

/**
 * A Zcash Worker first asks whether the user routes this kind of request through the private network (`mode`),
 * then either sends the request directly or hands it to the tunnel (`fetch`). `cancel` withdraws
 * the `fetch` with the same id once the Worker stops waiting for it; it has no reply.
 */
export type TransportWorkerRequest =
  | { id: number; kind: 'mode' }
  | {
      id: number
      kind: 'fetch'
      request: TransportFetchRequest
      providerId: string
      category: TransportRouteCategory
    }
  | { id: number; kind: 'cancel' }

export type TransportWorkerReply =
  | { id: number; ok: true; kind: 'mode'; routing: TransportRouting }
  | { id: number; ok: true; kind: 'fetch'; response: TransportFetchResponse }
  | { id: number; ok: false; error: string }

export interface TransportSession {
  clientId: string
  storagePassphrase: string
}

export function isTransportSession(value: unknown): value is TransportSession {
  if (!value || typeof value !== 'object') return false
  const { clientId, storagePassphrase } = value as Partial<TransportSession>
  return (
    typeof clientId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(clientId) &&
    typeof storagePassphrase === 'string' &&
    /^[a-f0-9]{64}$/.test(storagePassphrase)
  )
}

export type TransportTunnelCommand =
  | { id: number; kind: 'setup'; session: TransportSession }
  | { id: number; kind: 'fetch'; request: TransportFetchRequest }

export type TransportTunnelReply =
  | { id: number; ok: true; response?: TransportFetchResponse }
  | { id: number; ok: false; error: string }

/** Sent by the background so the offscreen document drops its tunnel. */
export const TRANSPORT_TUNNEL_CLOSE_OFFSCREEN_MESSAGE = 'TRANSPORT_TUNNEL_CLOSE_OFFSCREEN'
/** Sent by the background so the offscreen document readies its tunnel for `origins`. */
export const TRANSPORT_TUNNEL_PREWARM_OFFSCREEN_MESSAGE = 'TRANSPORT_TUNNEL_PREWARM_OFFSCREEN'

const MAX_PREWARM_ORIGINS = 8

/**
 * Destinations worth proving before a broadcast, reduced to distinct HTTPS origins so
 * endpoint paths and access tokens stay out of messages between extension contexts.
 */
export function transportPrewarmOrigins(urls: readonly unknown[]): string[] {
  const origins = new Set<string>()
  for (const value of urls) {
    if (origins.size === MAX_PREWARM_ORIGINS) break
    if (typeof value !== 'string') continue
    try {
      const url = new URL(value)
      if (url.protocol === 'https:') origins.add(url.origin)
    } catch {
      // Not a destination.
    }
  }
  return [...origins]
}

/** A destination's host for logs, without the path or query that may carry an access token. */
export function transportDestinationHost(value: string): string {
  try {
    return new URL(value).host
  } catch {
    return 'unknown host'
  }
}

/** The RPC a lightwalletd URL calls. */
export function lightwalletdMethod(url: URL): string | undefined {
  return /\/cash\.z\.wallet\.sdk\.rpc\.CompactTxStreamer\/(\w+)$/.exec(url.pathname)?.[1]
}

/**
 * A request's destination for logs: its host and, for a lightwalletd call, the RPC it calls.
 * Any other path, and every query, may carry an address or an access token and is left out.
 */
export function transportRequestLabel(value: string): string {
  try {
    const url = new URL(value)
    const method = lightwalletdMethod(url)
    return method ? `${url.host} ${method}` : url.host
  } catch {
    return 'unknown host'
  }
}

/**
 * The request groups the user switches: the estimate or quote before a transaction, its
 * broadcast with the status lookups that follow, and the activity history of every chain.
 * The Zcash categories and the router's request kinds are the finer detail behind them and
 * never appear in settings.
 */
export const TRANSPORT_ROUTE_GROUPS = Object.freeze(['estimate', 'broadcast', 'history'] as const)

export type TransportRouteGroup = (typeof TRANSPORT_ROUTE_GROUPS)[number]
type TransportRouteGroupSwitches = Readonly<Record<TransportRouteGroup, boolean>>

export function isTransportRouteGroup(value: unknown): value is TransportRouteGroup {
  return typeof value === 'string' && (TRANSPORT_ROUTE_GROUPS as readonly string[]).includes(value)
}

/** The group whose switch each Zcash category follows. */
export const TRANSPORT_CATEGORY_GROUPS = Object.freeze({
  broadcast: 'broadcast',
  feeQuote: 'estimate',
  // A lookup names the transaction, so it follows the broadcast it would otherwise expose.
  transactionLookup: 'broadcast',
  transparentHistory: 'history'
} satisfies Record<string, TransportRouteGroup>)

export type TransportRouteCategory = keyof typeof TRANSPORT_CATEGORY_GROUPS

/** Builds the switch for every group from one rule. */
export function transportRouteGroupSwitches(
  routed: (group: TransportRouteGroup) => boolean
): TransportRouteGroupSwitches {
  return Object.freeze(
    Object.fromEntries(TRANSPORT_ROUTE_GROUPS.map(group => [group, routed(group)]))
  ) as unknown as TransportRouteGroupSwitches
}

export interface TransportRouting {
  readonly providerId: string
  readonly enabled: boolean
  readonly groups: TransportRouteGroupSwitches
}

export function isTransportRouting(value: unknown): value is TransportRouting {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { providerId, enabled, groups } = value as Partial<TransportRouting>
  return (
    typeof providerId === 'string' &&
    providerId.length > 0 &&
    typeof enabled === 'boolean' &&
    !!groups &&
    typeof groups === 'object' &&
    !Array.isArray(groups) &&
    Object.keys(groups).length === TRANSPORT_ROUTE_GROUPS.length &&
    TRANSPORT_ROUTE_GROUPS.every(group => typeof groups[group] === 'boolean')
  )
}

/** Whether the saved choice sends any request group through the tunnel. */
export function routesThroughTunnel(routing: TransportRouting): boolean {
  return routing.enabled && TRANSPORT_ROUTE_GROUPS.some(group => routing.groups[group])
}

/**
 * Proves a freshly built tunnel reaches the destination through its exit. Destinations
 * include lightwalletd and zcashd JSON-RPC nodes, so any HTTP response counts unless the
 * destination refused the exit.
 */
export function reachabilityCheckRequest(origin: string): TransportFetchRequest {
  return { url: `${origin}/`, method: 'GET', headers: [['accept', '*/*']], body: null }
}

/**
 * Cloudflare challenges some exit addresses instead of forwarding to the destination. The
 * tunnel cannot pass a challenge, so every request through that exit gets the same answer.
 */
export function isRefusedExitResponse(response: TransportFetchResponse): boolean {
  return response.headers.some(
    ([name, value]) =>
      name.toLowerCase() === 'cf-mitigated' && value.trim().toLowerCase() === 'challenge'
  )
}

export function isReachableResponse(response: TransportFetchResponse): boolean {
  return response.status >= 100 && response.status <= 599 && !isRefusedExitResponse(response)
}
