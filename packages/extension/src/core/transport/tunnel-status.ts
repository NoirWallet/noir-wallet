/**
 * What the private tunnel is doing for the requests a user is waiting on, told to the wallet's
 * pages. The offscreen document owns the tunnel and reports each change to the background; the
 * background keeps the latest report in session storage, where every page reads it.
 */

import {
  isTransportDestinationChainId,
  transportDestinationFailure,
  TRANSPORT_RESET_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR
} from './protocol'

export const TRANSPORT_TUNNEL_STATUS_MESSAGE = 'TRANSPORT_TUNNEL_STATUS'
export const TRANSPORT_TUNNEL_STATUS_STORAGE_KEY = 'transportTunnelStatus'

/**
 * The destination of a request that failed while the tunnel worked: the chain whose RPC node it
 * is, or null for a service that is no chain's node.
 */
export interface TransportFailedDestination {
  readonly chainId: string | null
}

/** Times are epoch milliseconds, so a page that opens later can still judge their age. */
interface TransportTunnelStatus {
  /** Since when such a request has been waiting for a tunnel that can carry it. */
  readonly connectingSince: number | null
  /** When one last failed; null once an answer showed that the cause is gone. */
  readonly failedAt: number | null
  /**
   * Set when that failure was the destination's and the tunnel worked; null when the tunnel
   * could not carry the request.
   */
  readonly failedDestination: TransportFailedDestination | null
}

export const IDLE_TRANSPORT_TUNNEL_STATUS: TransportTunnelStatus = Object.freeze({
  connectingSince: null,
  failedAt: null,
  failedDestination: null
})

export function isTransportTunnelStatusTime(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

export function isTransportFailedDestination(
  value: unknown
): value is TransportFailedDestination | null {
  if (value === null) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return (
    Object.keys(value).length === 1 &&
    'chainId' in value &&
    isTransportDestinationChainId(value.chainId)
  )
}

/** An unreadable report is read as idle: the notice is advice, never a gate. */
export function parseTransportTunnelStatus(value: unknown): TransportTunnelStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return IDLE_TRANSPORT_TUNNEL_STATUS
  const { connectingSince, failedAt, failedDestination } = value as Record<string, unknown>
  if (
    !isTransportTunnelStatusTime(connectingSince) ||
    !isTransportTunnelStatusTime(failedAt) ||
    !isTransportFailedDestination(failedDestination)
  ) {
    return IDLE_TRANSPORT_TUNNEL_STATUS
  }
  // A destination is only ever reported with the failure it explains.
  const destination =
    failedAt === null || failedDestination === null ? null : { chainId: failedDestination.chainId }
  return { connectingSince, failedAt, failedDestination: destination }
}

/**
 * What a failed request says is not working, if anything. A request that was never sent, or
 * one that is safe to repeat, blames the tunnel: trying again or disabling private routing is
 * the remedy. A broadcast that was sent and went unanswered may have arrived, so its own flow
 * reports it. Turning Transport routing off resets the tunnel under its requests, which is no
 * failure of the network. A destination that turned the connection down, or stayed silent while
 * the tunnel answered for others, is at fault itself: the tunnel works.
 */
function transportFailureSource(
  error: unknown,
  repeatable: boolean
): 'tunnel' | 'destination' | null {
  const message = error instanceof Error ? error.message : ''
  if (message.includes(TRANSPORT_RESET_MESSAGE)) return null
  if (transportDestinationFailure(error)) return 'destination'
  return repeatable || message.startsWith(TRANSPORT_UNAVAILABLE_ERROR) ? 'tunnel' : null
}

interface TransportTunnelStatusReporter {
  /**
   * Follows one request a user is waiting on. `send` calls `sent` once the request entered the
   * tunnel; `repeatable` says sending the request again is harmless. `destination` describes
   * where the request goes when its caller has no other destination to turn to, so a failure
   * that is the destination's is told to the user. Without it such a failure is not recorded:
   * the caller moves on to its next node.
   */
  track<T>(
    send: (sent: () => void) => Promise<T>,
    repeatable: boolean,
    destination?: TransportFailedDestination
  ): Promise<T>
  /** Forgets the tunnel's record, for when private routing is turned off. */
  reset(): void
}

export function createTransportTunnelStatusReporter(options: {
  now(): number
  publish(status: TransportTunnelStatus): void
}): TransportTunnelStatusReporter {
  let waiting = 0
  let status = IDLE_TRANSPORT_TUNNEL_STATUS
  // Advanced by reset(), so a request that began earlier no longer changes the record.
  let generation = 0

  const update = (next: TransportTunnelStatus) => {
    const { failedDestination: destination } = next
    const { failedDestination: reported } = status
    if (
      next.connectingSince === status.connectingSince &&
      next.failedAt === status.failedAt &&
      (destination === reported ||
        (!!destination && !!reported && destination.chainId === reported.chainId))
    ) {
      return
    }
    status = next
    options.publish(status)
  }

  return {
    async track(send, repeatable, destination) {
      const started = generation
      let queued = true
      const settle = (failure: Pick<TransportTunnelStatus, 'failedAt' | 'failedDestination'>) => {
        if (started !== generation) return
        if (queued) waiting -= 1
        queued = false
        update({ connectingSince: waiting > 0 ? status.connectingSince : null, ...failure })
      }
      const unchanged = () => ({
        failedAt: status.failedAt,
        failedDestination: status.failedDestination
      })
      waiting += 1
      update({ ...unchanged(), connectingSince: status.connectingSince ?? options.now() })
      try {
        const answer = await send(() => settle(unchanged()))
        // An answer shows that the tunnel works. It does not show that another destination,
        // which could not be reached through it, can be reached now.
        const unreached = status.failedDestination
        settle(
          unreached && unreached.chainId !== destination?.chainId
            ? unchanged()
            : { failedAt: null, failedDestination: null }
        )
        return answer
      } catch (error) {
        const source = transportFailureSource(error, repeatable)
        if (source === 'tunnel') {
          settle({ failedAt: options.now(), failedDestination: null })
        } else if (source === 'destination' && destination) {
          settle({
            failedAt: options.now(),
            failedDestination: { chainId: destination.chainId }
          })
        } else {
          settle(unchanged())
        }
        throw error
      }
    },
    reset() {
      generation += 1
      waiting = 0
      update(IDLE_TRANSPORT_TUNNEL_STATUS)
    }
  }
}

/** A tunnel that is ready within this never shows as connecting. */
export const TRANSPORT_CONNECTING_NOTICE_DELAY_MS = 3_000
/** How long a failure stays on screen unless the user dismisses it or a request succeeds. */
export const TRANSPORT_FAILURE_NOTICE_MS = 120_000
/** Past this a "connecting" report is taken as left behind by a document that went away. */
const CONNECTING_REPORT_MAX_AGE_MS = 15 * 60_000

interface TransportTunnelNotice {
  /**
   * `failed` says the tunnel could not carry a request; `unreachable` says it works and the
   * destination, described by `destination`, could not be reached through it.
   */
  readonly kind: 'connecting' | 'failed' | 'unreachable' | null
  readonly destination?: TransportFailedDestination
  /** When the notice changes without a new report, for the page to look again. */
  readonly nextChangeAt: number | null
}

/**
 * What a page shows for `status` at `now`. Connecting outranks an earlier failure: a new
 * attempt is under way. `dismissedFailedAt` is the failure whose notice the user closed.
 */
export function transportTunnelNotice(
  status: TransportTunnelStatus,
  now: number,
  dismissedFailedAt: number | null = null
): TransportTunnelNotice {
  const { connectingSince, failedAt, failedDestination } = status
  if (connectingSince !== null && now - connectingSince < CONNECTING_REPORT_MAX_AGE_MS) {
    const shownAt = connectingSince + TRANSPORT_CONNECTING_NOTICE_DELAY_MS
    return now >= shownAt
      ? { kind: 'connecting', nextChangeAt: connectingSince + CONNECTING_REPORT_MAX_AGE_MS }
      : { kind: null, nextChangeAt: shownAt }
  }
  if (failedAt !== null && failedAt !== dismissedFailedAt) {
    const hiddenAt = failedAt + TRANSPORT_FAILURE_NOTICE_MS
    if (now < hiddenAt) {
      return failedDestination
        ? { kind: 'unreachable', destination: failedDestination, nextChangeAt: hiddenAt }
        : { kind: 'failed', nextChangeAt: hiddenAt }
    }
  }
  return { kind: null, nextChangeAt: null }
}
