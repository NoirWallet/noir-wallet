import { ReadyFlag, TimeoutError, waitForSharedPromise, withTimeout } from '@/lib/async-utils'
import {
  isReachableResponse,
  isRefusedExitResponse,
  TRANSPORT_DESTINATION_REJECTED_ERROR,
  TRANSPORT_DESTINATION_UNREACHABLE_ERROR,
  TRANSPORT_RESET_MESSAGE as RESET_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  transportDestinationFailure,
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
  /** Bounds the wait for the destination itself, see {@link TransportDestinationJudgement}. */
  judge?: TransportDestinationJudgement
}

/**
 * How a destination that stays silent is judged. The tunnel does not say why an answer is late:
 * an exit that stopped forwarding and a destination the exit may not connect to are both
 * silence. Another destination answering through the same tunnel meanwhile tells them apart.
 */
interface TransportDestinationJudgement {
  /**
   * How long the destination may stay silent before it is judged. Counted from its last answer
   * to any request, not from when a request was sent: a tunnel answers one destination's
   * requests one after another, so a request can wait its turn for longer while the destination
   * answers the ones ahead of it.
   *
   * The verdict itself waits for `controls` to tell: on a tunnel that was just built every
   * first answer is slow, and a control that has not answered yet says nothing against the
   * tunnel. The destination's own answer still ends the wait meanwhile.
   */
  limitMs: number
  /** Silence after which `controls` are asked. */
  comparisonDelayMs: number
  /**
   * How long the destination still has once a control answered. First answers through one
   * tunnel arrive seconds apart, so a destination a little behind a control is not yet silent.
   */
  graceMs: number
  /**
   * Origins of other destinations that answer through a working tunnel, in the order to try
   * them. Destinations the caller could use instead make the best comparison: their answer also
   * shows that turning to them helps, which an answer on some connection the tunnel already
   * holds open does not.
   */
  controls: readonly string[]
}

/** Others asked while a destination is silent; `answered` and `toldAt` are set once they told. */
interface DestinationComparison {
  told: Promise<null>
  answered?: boolean
  toldAt?: number
}

/**
 * How many controls are asked at once. One that happens to be out of reach itself must not
 * decide the comparison; controls already set aside are passed over for the next in the list.
 */
const CONTROLS_ASKED = 2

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
 * destination that turns the connection down itself, or stays silent while the tunnel answers
 * for others, costs no tunnel: it is left alone for a while and its requests fail unsent.
 */
export class TransportTunnelSupervisor {
  private link: TransportTunnelLink | null = null
  private readyAt: number | null = null
  private readonly verifiedAt = new Map<string, number>()
  /**
   * The destinations left alone, each with when and why its last request failed while the
   * tunnel worked. Kept across tunnels: a refusal is the destination's own answer, and exits
   * share the policy on the addresses they connect to, so a new exit would fare the same.
   */
  private readonly setAside = new Map<string, { at: number; failure: string }>()
  /** When each destination last answered any request on the current tunnel. */
  private readonly answeredAt = new Map<string, number>()
  /**
   * The latest comparison made for each silent destination. Every request waiting on that
   * destination shares it: asked once each, the others would answer one request and keep the
   * next waiting, and the same silence would get two verdicts.
   */
  private readonly comparisons = new Map<string, DestinationComparison>()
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
   * `wait` is for a request a user is watching, see {@link TransportTunnelWait}. Its `judge`
   * bounds the silence of the destination during the check ahead of the request and, for a
   * request that is safe to repeat, during the request itself. A request that must not be
   * repeated keeps the full wait once it was sent: giving up early would leave its caller to
   * send it twice.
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
        const ready = this.healthyWithin(origin, wait.limitMs, proveFirst, withdrawn, wait.judge)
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
        const { fetchTimeoutMs } = this.options
        const response = await (wait.judge && !proveFirst
          ? this.fetchJudged(link, origin, request, wait.judge, wait.judge.limitMs, fetchTimeoutMs)
          : this.ask(link, origin, request, fetchTimeoutMs))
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
        const failure = transportDestinationFailure(error)
        if (failure) this.setDestinationAside(origin, failure)
        if (this.link === link) {
          this.requestsInTunnel -= 1
          // Other requests are still waiting on this tunnel; their outcome decides its fate.
          // An unproven request may simply have met a destination this exit cannot reach, so it
          // also spares a tunnel that just served another destination.
          if (this.requestsInTunnel > 0 || (!proveFirst && this.isUsedElsewhere(origin))) {
            this.verifiedAt.delete(origin)
          } else if (!failure) {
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
        if (this.setAsideFailure(origin)) continue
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

  /** Why the destination failed too recently to be asked again, or null once it may be. */
  private setAsideFailure(origin: string): string | null {
    const record = this.setAside.get(origin)
    if (!record) return null
    if (this.options.now() - record.at <= this.options.rejectionMemoryMs) return record.failure
    this.setAside.delete(origin)
    return null
  }

  private setDestinationAside(origin: string, failure: string): void {
    this.setAside.set(origin, { at: this.options.now(), failure })
    this.verifiedAt.delete(origin)
    this.options.log?.(
      `${transportDestinationHost(origin)} ` +
        (failure === TRANSPORT_DESTINATION_REJECTED_ERROR
          ? 'rejected the connection'
          : 'did not answer while the tunnel carried other answers') +
        `: its requests fail unsent for ` +
        `${Math.round(this.options.rejectionMemoryMs / 1000)} s and the tunnel is kept`
    )
  }

  /**
   * `link.fetch`, noting that the destination answered. A late answer counts too: it shows the
   * destination can be reached through this tunnel after all, so it is no longer left alone.
   */
  private async ask(
    link: TransportTunnelLink,
    origin: string,
    request: TransportFetchRequest,
    timeoutMs: number
  ): Promise<TransportFetchResponse> {
    const response = await link.fetch(request, timeoutMs)
    if (this.link === link && isReachableResponse(response)) {
      this.answeredAt.set(origin, this.options.now())
      if (this.setAside.delete(origin)) {
        this.options.log?.(
          `${transportDestinationHost(origin)} answered after all: its requests are sent again`
        )
      }
    }
    return response
  }

  /**
   * `link.fetch` for a destination under judgement. Once the destination was silent for
   * `limitMs` and the destinations it is compared with have told, the caller stops waiting,
   * while the tunnel page runs the request to its own end, `timeoutMs` at most. A request that
   * only waits its turn behind others the destination is answering is not cut short: see
   * {@link TransportDestinationJudgement.limitMs}.
   *
   * A destination that stayed silent while the same tunnel carried the answer of one it was
   * compared with, and for `graceMs` after that answer, is reported as unreachable: the tunnel
   * works, so another exit is not the remedy. When none of them answers either, the failure is
   * the tunnel's. A request that failed before the comparison was due is not judged: a
   * connection that broke says nothing about whether the destination can be reached.
   */
  private async fetchJudged(
    link: TransportTunnelLink,
    origin: string,
    request: TransportFetchRequest,
    judge: TransportDestinationJudgement,
    limitMs: number,
    timeoutMs: number
  ): Promise<TransportFetchResponse> {
    const startedAt = this.options.now()
    const silentSince = () => Math.max(startedAt, this.answeredAt.get(origin) ?? startedAt)
    const outcome = this.ask(link, origin, request, timeoutMs).then(
      response => ({ response }),
      (error: unknown) => ({ error })
    )
    const unreachable = (error: unknown) =>
      new Error(`${TRANSPORT_DESTINATION_UNREACHABLE_ERROR}: ${errorMessage(error)}`, {
        cause: error
      })
    // What the others told before this silence began says nothing about it.
    const comparisonFor = (since: number) => {
      const made = this.comparisons.get(origin)
      return made?.toldAt !== undefined && made.toldAt < since ? undefined : made
    }
    for (;;) {
      const since = silentSince()
      const silentFor = this.options.now() - since
      let comparison = comparisonFor(since)
      if (!comparison && silentFor >= judge.comparisonDelayMs) {
        comparison = this.compare(link, origin, judge.controls)
      }
      // The verdict is due at the limit, and no sooner than the grace a control's answer leaves.
      const graceLeft =
        comparison?.answered && comparison.toldAt !== undefined
          ? comparison.toldAt + judge.graceMs - this.options.now()
          : 0
      const dueIn = Math.max(limitMs - silentFor, graceLeft)
      // Without a comparison the limit came before one was due, and the silence is not judged.
      if (dueIn <= 0 && (!comparison || comparison.answered !== undefined)) {
        const silent = new TimeoutError(
          `Private tunnel fetch timed out after ${Math.round(silentFor)}ms`
        )
        throw comparison?.answered && this.link === link ? unreachable(silent) : silent
      }
      // Look again when the comparison or the verdict is due. With a comparison, also often
      // enough to start the next one on time should the destination answer another request.
      const waitMs = !comparison
        ? Math.min(judge.comparisonDelayMs, limitMs) - silentFor
        : dueIn > 0
          ? Math.min(dueIn, judge.comparisonDelayMs)
          : judge.comparisonDelayMs
      const telling = comparison && comparison.answered === undefined ? [comparison.told] : []
      const settled = await withTimeout(Promise.race([outcome, ...telling]), waitMs).catch(
        () => null
      )
      // Woken by the clock or by the comparison: look again.
      if (!settled) continue
      if ('response' in settled) return settled.response
      // A refusal is the destination's own answer and needs no comparison.
      const made = comparisonFor(silentSince())
      if (
        made &&
        transportDestinationFailure(settled.error) !== TRANSPORT_DESTINATION_REJECTED_ERROR
      ) {
        await made.told
        if (made.answered && this.link === link) throw unreachable(settled.error)
      }
      throw settled.error
    }
  }

  /** Starts the comparison every request waiting on the silent `origin` goes by. */
  private compare(
    link: TransportTunnelLink,
    origin: string,
    controls: readonly string[]
  ): DestinationComparison {
    const comparison: DestinationComparison = { told: Promise.resolve(null) }
    comparison.told = this.controlAnswers(link, origin, controls).then(answered => {
      comparison.answered = answered
      comparison.toldAt = this.options.now()
      return null
    })
    this.comparisons.set(origin, comparison)
    return comparison
  }

  /**
   * Asks `controls` through the tunnel and tells whether one of them answers. Each has as long
   * as a destination check: the limit of the silent `origin` is too short for a first answer
   * through a tunnel that was just built and is busy. Any HTTP answer counts, a challenged exit
   * included: it came back through the exit.
   */
  private async controlAnswers(
    link: TransportTunnelLink,
    origin: string,
    candidates: readonly string[]
  ): Promise<boolean> {
    const controls = candidates
      .filter(control => control !== origin && !this.setAsideFailure(control))
      .slice(0, CONTROLS_ASKED)
    if (this.link !== link || controls.length === 0) return false
    const host = transportDestinationHost(origin)
    const askedAt = this.options.now()
    this.options.log?.(
      `${host} is silent: asking ${controls.map(transportDestinationHost).join(', ')}`
    )
    return new Promise<boolean>(resolve => {
      let unanswered = controls.length
      for (const control of controls) {
        const check = reachabilityCheckRequest(control)
        this.ask(link, control, check, this.checkTimeoutMs(control)).then(
          answer => {
            if (this.link === link && isReachableResponse(answer)) {
              this.verifiedAt.set(control, this.options.now())
            }
            this.options.log?.(
              `${transportDestinationHost(control)} answered ` +
                `${Math.round(this.options.now() - askedAt)} ms after it was asked about ${host}`
            )
            resolve(true)
          },
          () => {
            unanswered -= 1
            if (unanswered > 0) return
            this.options.log?.(
              `none of those asked about ${host} answered within ` +
                `${Math.round(this.options.now() - askedAt)} ms`
            )
            resolve(false)
          }
        )
      }
    })
  }

  /** A destination's first answer through a tunnel takes longer than its later ones. */
  private checkTimeoutMs(origin: string): number {
    return this.verifiedAt.has(origin)
      ? this.options.recheckTimeoutMs
      : this.options.healthCheckTimeoutMs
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
    withdrawn?: AbortSignal,
    judge?: TransportDestinationJudgement
  ): Promise<TransportTunnelLink> {
    const ready = this.ensureHealthy(origin, proveFirst, withdrawn, judge)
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
    withdrawn?: AbortSignal,
    judge?: TransportDestinationJudgement
  ): Promise<TransportTunnelLink> {
    const epoch = this.epoch
    for (;;) {
      if (this.epoch !== epoch) throw new Error(RESET_MESSAGE)
      if (withdrawn?.aborted) throw new Error('request was withdrawn')
      // Failing at once lets the caller move on to its next endpoint.
      const failure = this.setAsideFailure(origin)
      if (failure) throw new Error(`${TRANSPORT_UNAVAILABLE_ERROR}: ${failure}`)
      if (this.link && !this.link.isAlive()) this.discard()
      if (this.link && this.isFresh(origin)) return this.link
      if (!proveFirst) {
        const usable = this.usableLink()
        if (usable) return usable
      }
      const building = this.building
      if (!building) {
        await this.startBuild(origin, proveFirst, judge)
        continue
      }
      const done = building.origin === origin ? building.done : building.done.catch(() => undefined)
      if (proveFirst || building.setup.ready) await done
      else await Promise.race([building.setup.wait(), done])
    }
  }

  private startBuild(
    origin: string,
    proveFirst: boolean,
    judge?: TransportDestinationJudgement
  ): Promise<void> {
    const setup = new ReadyFlag()
    const done = this.buildFor(origin, setup, proveFirst, judge).finally(() => {
      if (this.building?.done !== done) return
      this.building = null
      this.scheduleIdleClose()
    })
    this.building = { origin, setup, done }
    return done
  }

  private async buildFor(
    origin: string,
    setup: ReadyFlag,
    proveFirst: boolean,
    judge?: TransportDestinationJudgement
  ): Promise<void> {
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
        const checkTimeoutMs = this.checkTimeoutMs(origin)
        const check = reachabilityCheckRequest(origin)
        const probe = await (judge
          ? this.fetchJudged(
              link,
              origin,
              check,
              judge,
              Math.min(judge.limitMs, checkTimeoutMs),
              checkTimeoutMs
            )
          : this.ask(link, origin, check, checkTimeoutMs))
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
        // The exit works and the failure is the destination's: replacing it would change nothing.
        const failure = transportDestinationFailure(error)
        if (failure) {
          this.setDestinationAside(origin, failure)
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
    this.answeredAt.clear()
    this.comparisons.clear()
    this.requestsInTunnel = 0
    link?.close()
  }
}
