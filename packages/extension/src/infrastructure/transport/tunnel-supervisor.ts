import { ReadyFlag, waitForSharedPromise, withTimeout } from '@/lib/async-utils'
import {
  isReachableResponse,
  isRefusedExitResponse,
  isTransportDestinationRejection,
  TRANSPORT_DESTINATION_REJECTED_ERROR,
  TRANSPORT_RESET_MESSAGE as RESET_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  transportDestinationHost,
  transportRequestLabel,
  reachabilityCheckRequest,
  type TransportFetchRequest,
  type TransportFetchResponse
} from '@/core/transport/protocol'

/** One isolated connection to a registered provider. */
export interface TransportTunnelLink {
  setup(timeoutMs: number): Promise<void>
  fetch(request: TransportFetchRequest, timeoutMs: number): Promise<TransportFetchResponse>
  /** False once the page hosting the tunnel is gone. */
  isAlive(): boolean
  /** Ends the tunnel and rejects its unanswered requests. */
  close(): void
}

interface TransportTunnelSupervisorOptions {
  openLink(): Promise<TransportTunnelLink>
  now(): number
  setupTimeoutMs: number
  /** Bound on the first destination check of a tunnel, which includes DNS and TLS setup. */
  healthCheckTimeoutMs: number
  /** Bound on re-checking a destination this tunnel already reached. */
  recheckTimeoutMs: number
  /** How long a destination stays proven after its last answer. */
  healthFreshMs: number
  /** How long a destination that turned the connection down is left alone. */
  rejectionMemoryMs: number
  idleCloseMs?(): number
  fetchTimeoutMs: number
  maxBuildAttempts: number
  log?(message: string): void
}

/** How a request a user is watching waits for the tunnel. */
export interface TransportTunnelWait {
  /**
   * Bound on the wait for a usable tunnel. Past it the request fails unsent while the build
   * goes on, so the next try finds the tunnel further along.
   */
  limitMs?: number
  /** Called once the request entered the tunnel. */
  onSent?(): void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Private broadcast network failed'
}

/** HTTP status plus any gRPC status the destination put in the headers. */
function describeAnswer(response: TransportFetchResponse): string {
  const header = (name: string) => response.headers.find(([key]) => key.toLowerCase() === name)?.[1]
  const grpcStatus = header('grpc-status')
  const grpcMessage = header('grpc-message')
  return [
    `HTTP ${response.status}`,
    grpcStatus === undefined ? null : `grpc-status ${grpcStatus}`,
    grpcMessage ? `grpc-message "${grpcMessage.slice(0, 200)}"` : null
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * Keeps one usable private tunnel. A tunnel carries a request only after it recently reached the
 * request's destination: unusable exits are replaced before the request is sent, and a tunnel
 * that went quiet is re-checked briefly instead of holding the request until it times out. A
 * destination that turns the connection down itself costs no tunnel: it is left alone for a
 * while and its requests fail unsent.
 */
export class TransportTunnelSupervisor {
  private link: TransportTunnelLink | null = null
  private readyAt: number | null = null
  private readonly verifiedAt = new Map<string, number>()
  /**
   * When each destination last turned the connection down. Kept across tunnels: the answer is
   * the destination's, so a new exit would be told the same.
   */
  private readonly rejectedAt = new Map<string, number>()
  /** The one build in flight and the destination it is proving. */
  private building: { origin: string; setup: ReadyFlag; done: Promise<void> } | null = null
  /** Requests waiting for an answer on the current tunnel. */
  private requestsInTunnel = 0
  private idleTimer?: ReturnType<typeof setTimeout>
  /** Numbers requests in the log. */
  private requestCount = 0
  /** Advanced by close(), so work that started earlier stops instead of rebuilding. */
  private epoch = 0

  constructor(private readonly options: TransportTunnelSupervisorOptions) {}

  /**
   * Sends `request` through a tunnel that recently reached its destination. `withdrawn` lets
   * the caller take the request back while the tunnel is still being prepared.
   *
   * `proveFirst: false` is for a request that is safe to repeat: a tunnel that recently answered
   * carries it without the destination check, whose result the request itself would report
   * anyway. With many destinations in use, checking each one first would hold every first
   * request behind a queue of checks.
   *
   * `wait` is for a request a user is watching, see {@link TransportTunnelWait}.
   */
  async fetch(
    request: TransportFetchRequest,
    withdrawn?: AbortSignal,
    proveFirst = true,
    wait: TransportTunnelWait = {}
  ): Promise<TransportFetchResponse> {
    const label = `#${++this.requestCount} ${transportRequestLabel(request.url)}`
    const log = (message: string) => this.options.log?.(`${label}: ${message}`)
    const queuedAt = this.options.now()
    const since = (from: number) => Math.round(this.options.now() - from)
    let sentAt: number | null = null
    // The caller gives up on its own clock; this records whether the request had left by then.
    const onWithdrawn = () => {
      log(
        sentAt === null
          ? `caller stopped waiting after ${since(queuedAt)} ms, before the tunnel was ready: NOT SENT`
          : `caller stopped waiting after ${since(queuedAt)} ms, ${since(sentAt)} ms after it was SENT: outcome unknown to the caller`
      )
    }
    withdrawn?.addEventListener('abort', onWithdrawn, { once: true })
    log('waiting for the tunnel')
    try {
      let origin: string
      let link: TransportTunnelLink
      try {
        origin = new URL(request.url).origin
        withdrawn?.throwIfAborted()
        const ready = this.healthyWithin(origin, wait.limitMs, proveFirst, withdrawn)
        link = await (withdrawn ? waitForSharedPromise(ready, withdrawn) : ready)
        if (withdrawn?.aborted) throw new Error('request was withdrawn')
        if (this.link !== link || !link.isAlive()) throw new Error(RESET_MESSAGE)
      } catch (error) {
        // Nothing was sent: callers rely on this prefix to say so.
        const message = errorMessage(error)
        log(`NOT SENT after ${since(queuedAt)} ms: ${message}`)
        throw new Error(
          message.startsWith(TRANSPORT_UNAVAILABLE_ERROR)
            ? message
            : `${TRANSPORT_UNAVAILABLE_ERROR}: ${message}`
        )
      }
      const startedAt = this.options.now()
      sentAt = startedAt
      log(`SENT after waiting ${since(queuedAt)} ms for the tunnel`)
      wait.onSent?.()
      this.requestsInTunnel += 1
      try {
        const response = await link.fetch(request, this.options.fetchTimeoutMs)
        const refused = isRefusedExitResponse(response)
        if (this.link === link) {
          this.requestsInTunnel -= 1
          // The next request checks the destination again, which replaces a refused exit.
          if (refused) this.verifiedAt.delete(origin)
          else this.verifiedAt.set(origin, this.options.now())
        }
        log(
          `answered ${describeAnswer(response)} ${since(startedAt)} ms after sending` +
            (refused ? ' (the destination refused this exit)' : '') +
            (withdrawn?.aborted ? ' (too late: the caller had stopped waiting)' : '')
        )
        return response
      } catch (error) {
        // A failed request usually means the exit stopped forwarding; rebuild before the next
        // one. The request is not repeated: it may have reached the destination.
        log(`failed ${since(startedAt)} ms after sending: ${errorMessage(error)}`)
        const rejected = isTransportDestinationRejection(error)
        if (rejected) this.rememberRejection(origin)
        if (this.link === link) {
          this.requestsInTunnel -= 1
          // Other requests are still waiting on this tunnel; their outcome decides its fate.
          // An unproven request may simply have met a destination this exit cannot reach, so it
          // also spares a tunnel that just served another destination.
          if (this.requestsInTunnel > 0 || (!proveFirst && this.isUsedElsewhere(origin))) {
            this.verifiedAt.delete(origin)
          } else if (!rejected) {
            this.discard()
          }
        }
        throw error
      }
    } finally {
      withdrawn?.removeEventListener('abort', onWithdrawn)
      this.scheduleIdleClose()
    }
  }

  /**
   * Builds the tunnel and proves each destination ahead of a request. Failures are left for
   * the request itself to report.
   */
  async prewarm(origins: readonly string[]): Promise<void> {
    const epoch = this.epoch
    for (const value of origins) {
      if (this.epoch !== epoch) return
      try {
        const origin = new URL(value).origin
        if (this.hasRejected(origin)) continue
        await this.ensureHealthy(origin)
      } catch (error) {
        this.options.log?.(`prewarm failed: ${errorMessage(error)}`)
      }
    }
    this.scheduleIdleClose()
  }

  private scheduleIdleClose(): void {
    clearTimeout(this.idleTimer)
    if (!this.options.idleCloseMs || !this.link || this.building || this.requestsInTunnel) return
    this.idleTimer = setTimeout(() => {
      if (!this.building && !this.requestsInTunnel) this.close()
    }, this.options.idleCloseMs())
  }

  /** Drops the tunnel, for example when the user turns private routing off. */
  close(): void {
    this.epoch += 1
    // The build in flight stops on its own; later requests must not wait on it.
    this.building = null
    this.discard()
  }

  /**
   * The tunnel, while it is set up and recently answered for some destination. A tunnel that
   * went quiet may have stopped forwarding, which the brief destination check finds out sooner
   * than a request held until it times out.
   */
  private usableLink(): TransportTunnelLink | null {
    if (!this.link || this.readyAt === null || !this.link.isAlive()) return null
    if (this.options.now() - this.readyAt <= this.options.healthFreshMs) return this.link
    for (const origin of this.verifiedAt.keys()) {
      if (this.isFresh(origin)) return this.link
    }
    return null
  }

  private isFresh(origin: string): boolean {
    const verifiedAt = this.verifiedAt.get(origin)
    return verifiedAt !== undefined && this.options.now() - verifiedAt <= this.options.healthFreshMs
  }

  /** The destination turned the connection down too recently to be asked again. */
  private hasRejected(origin: string): boolean {
    const rejectedAt = this.rejectedAt.get(origin)
    if (rejectedAt === undefined) return false
    if (this.options.now() - rejectedAt <= this.options.rejectionMemoryMs) return true
    this.rejectedAt.delete(origin)
    return false
  }

  private rememberRejection(origin: string): void {
    this.rejectedAt.set(origin, this.options.now())
    this.verifiedAt.delete(origin)
    this.options.log?.(
      `${transportDestinationHost(origin)} rejected the connection: its requests fail unsent for ` +
        `${Math.round(this.options.rejectionMemoryMs / 1000)} s and the tunnel is kept`
    )
  }

  /**
   * The tunnel is carrying a request or just answered for another destination, so a failed
   * check points at this destination and must not take the tunnel down with it.
   */
  private isUsedElsewhere(origin: string): boolean {
    if (!this.link?.isAlive()) return false
    if (this.requestsInTunnel > 0) return true
    for (const other of this.verifiedAt.keys()) {
      if (other !== origin && this.isFresh(other)) return true
    }
    return false
  }

  /** `ensureHealthy`, no longer awaited once `limitMs` passed; the build itself goes on. */
  private healthyWithin(
    origin: string,
    limitMs: number | undefined,
    proveFirst: boolean,
    withdrawn?: AbortSignal
  ): Promise<TransportTunnelLink> {
    const ready = this.ensureHealthy(origin, proveFirst, withdrawn)
    if (limitMs === undefined) return ready
    // Once the wait is over, a failure of the build is no longer this request's to report.
    ready.catch(() => undefined)
    return withTimeout(ready, limitMs, 'Private tunnel')
  }

  /**
   * `withdrawn` is the caller's signal: once it fired nobody waits for this destination, and a
   * check started for it would only hold back the requests queued behind it.
   */
  private async ensureHealthy(
    origin: string,
    proveFirst = true,
    withdrawn?: AbortSignal
  ): Promise<TransportTunnelLink> {
    const epoch = this.epoch
    for (;;) {
      if (this.epoch !== epoch) throw new Error(RESET_MESSAGE)
      if (withdrawn?.aborted) throw new Error('request was withdrawn')
      // Failing at once lets the caller move on to its next endpoint.
      if (this.hasRejected(origin)) {
        throw new Error(`${TRANSPORT_UNAVAILABLE_ERROR}: ${TRANSPORT_DESTINATION_REJECTED_ERROR}`)
      }
      if (this.link && !this.link.isAlive()) this.discard()
      if (this.link && this.isFresh(origin)) return this.link
      if (!proveFirst) {
        const usable = this.usableLink()
        if (usable) return usable
      }
      const building = this.building
      if (!building) {
        await this.startBuild(origin, proveFirst)
        continue
      }
      const done = building.origin === origin ? building.done : building.done.catch(() => undefined)
      if (proveFirst || building.setup.ready) await done
      else await Promise.race([building.setup.wait(), done])
    }
  }

  private startBuild(origin: string, proveFirst: boolean): Promise<void> {
    const setup = new ReadyFlag()
    const done = this.buildFor(origin, setup, proveFirst).finally(() => {
      if (this.building?.done !== done) return
      this.building = null
      this.scheduleIdleClose()
    })
    this.building = { origin, setup, done }
    return done
  }

  private async buildFor(origin: string, setup: ReadyFlag, proveFirst: boolean): Promise<void> {
    const host = transportDestinationHost(origin)
    const epoch = this.epoch
    const assertNotClosed = () => {
      if (this.epoch !== epoch) throw new Error(RESET_MESSAGE)
    }
    let lastError: unknown
    // Checking the tunnel already in place is not a build: an idle tunnel that stopped
    // forwarding must not use up one of the attempts to build its replacement.
    const attempts = this.options.maxBuildAttempts + (this.link ? 1 : 0)
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const startedAt = this.options.now()
      const elapsed = () => Math.round(this.options.now() - startedAt)
      try {
        let link = this.link
        if (!link) {
          link = await this.options.openLink()
          if (this.epoch !== epoch) {
            link.close()
            throw new Error(RESET_MESSAGE)
          }
          this.link = link
          await link.setup(this.options.setupTimeoutMs)
          assertNotClosed()
          if (this.link !== link) throw new Error(RESET_MESSAGE)
          this.readyAt = this.options.now()
          setup.markReady()
          this.options.log?.(`attempt ${attempt}: tunnel ready in ${elapsed()} ms`)
          if (!proveFirst) return
        }
        const probe = await link.fetch(
          reachabilityCheckRequest(origin),
          this.verifiedAt.has(origin)
            ? this.options.recheckTimeoutMs
            : this.options.healthCheckTimeoutMs
        )
        if (!isReachableResponse(probe)) {
          throw new Error(
            isRefusedExitResponse(probe)
              ? 'Private broadcast destination refused this exit'
              : 'Private broadcast destination check failed'
          )
        }
        if (this.link !== link) throw new Error(RESET_MESSAGE)
        this.verifiedAt.set(origin, this.options.now())
        this.options.log?.(
          `attempt ${attempt}: ${host} reachable (${describeAnswer(probe)}) after ${elapsed()} ms`
        )
        return
      } catch (error) {
        assertNotClosed()
        lastError = error
        this.options.log?.(
          `attempt ${attempt} for ${host} failed after ${elapsed()} ms: ${errorMessage(error)}`
        )
        // The exit delivered the destination's own answer: replacing it would change nothing.
        if (isTransportDestinationRejection(error)) {
          this.rememberRejection(origin)
          break
        }
        if (this.isUsedElsewhere(origin)) {
          this.verifiedAt.delete(origin)
          break
        }
        this.discard()
      }
    }
    throw new Error(`${TRANSPORT_UNAVAILABLE_ERROR}: ${errorMessage(lastError)}`)
  }

  private discard(): void {
    clearTimeout(this.idleTimer)
    const link = this.link
    this.link = null
    this.readyAt = null
    this.verifiedAt.clear()
    this.requestsInTunnel = 0
    link?.close()
  }
}
