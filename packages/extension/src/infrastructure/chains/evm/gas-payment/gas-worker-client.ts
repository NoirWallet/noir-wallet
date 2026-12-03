import { DedupPromise, LatestAttempt, waitForDelayOrAbort } from '@/lib/async-utils'
import { FetchHttpError, FetchTimeoutError, fetchWithTimeout } from '@/lib/fetch-utils'
import { GasWorkerError, aaCodeFromMessage, isInsufficientTokenMessage } from './errors'
import {
  EVM_GAS_CIRCUIT_COOLDOWN_MS,
  EVM_GAS_CIRCUIT_FAILURES,
  EVM_GAS_CIRCUIT_WINDOW_MS,
  EVM_GAS_RETRY_AFTER_CAP_MS,
  EVM_GAS_RETRY_BACKOFF_MAX_MS,
  EVM_GAS_RETRY_BACKOFF_MIN_MS,
  EVM_GAS_RETRY_LIMIT,
  evmGasBackgroundFetchTimeoutMs,
  evmGasWorkerMethodClass
} from './timeouts'

export interface EvmGasWorkerCallOptions {
  readonly chainId: string
  readonly numericChainId: number
  readonly signal?: AbortSignal
  readonly deadlineAt: number
  readonly bypassCircuit?: boolean
  /** Monitor lookups must not open the quote circuit. */
  readonly recordCircuit?: boolean
  /** When set, a newer key discards this result after it settles. */
  readonly latestKey?: string
}

export interface EvmGasWorkerClientOptions {
  readonly origin: string
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

interface CircuitState {
  failures: number[]
  openedUntil: number
}

export type EvmGasWorkerResponse =
  | { readonly stale: true }
  | { readonly stale: false; readonly result: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function backoffMs(): number {
  const span = EVM_GAS_RETRY_BACKOFF_MAX_MS - EVM_GAS_RETRY_BACKOFF_MIN_MS
  const jitter = crypto.getRandomValues(new Uint32Array(1))[0] % (span + 1)
  return EVM_GAS_RETRY_BACKOFF_MIN_MS + jitter
}

function retryAfterMs(header: string | undefined, now: number): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.ceil(seconds * 1000), EVM_GAS_RETRY_AFTER_CAP_MS)
  }
  const date = Date.parse(header)
  if (Number.isFinite(date)) {
    return Math.min(Math.max(0, date - now), EVM_GAS_RETRY_AFTER_CAP_MS)
  }
  return undefined
}

function callerAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function asWorkerError(error: unknown, now: number): GasWorkerError {
  if (error instanceof GasWorkerError) return error
  if (error instanceof FetchTimeoutError) {
    return new GasWorkerError('timeout', 'Request timed out.', { retryable: true })
  }
  if (error instanceof FetchHttpError) {
    const retryAfter = retryAfterMs(error.retryAfter, now)
    if (error.status === 429) {
      return new GasWorkerError('unavailable', 'Request timed out.', {
        retryable: true,
        retryAfterMs: retryAfter ?? EVM_GAS_RETRY_BACKOFF_MIN_MS
      })
    }
    if (error.status === 504 || error.status === 408) {
      return new GasWorkerError('timeout', 'Request timed out.', { retryable: true })
    }
    if (error.status >= 500) {
      return new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
    }
    if (error.status === 400 || error.status === 403) {
      return new GasWorkerError('policy', 'USDC fee payment was rejected.')
    }
    return new GasWorkerError('unavailable', 'USDC fee payment is unavailable.')
  }
  if (error instanceof TypeError) {
    return new GasWorkerError('network', 'USDC fee quote unavailable.', { retryable: true })
  }
  return new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
}

function rpcError(value: unknown): GasWorkerError {
  const message =
    isRecord(value) && typeof value.message === 'string'
      ? value.message
      : 'Gas worker request failed'
  const aaCode = aaCodeFromMessage(message)
  if (aaCode) return new GasWorkerError('aa', 'The fee payment was rejected.', { aaCode })
  if (isInsufficientTokenMessage(message)) {
    return new GasWorkerError(
      'insufficient-token',
      'Not enough of the fee token for the network fee.'
    )
  }
  if (/policy|not allowed|forbidden|whitelist|rejected/i.test(message)) {
    return new GasWorkerError('policy', 'USDC fee payment was rejected.')
  }
  return new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
}

export function parseGasWorkerResult(body: unknown): unknown {
  if (Array.isArray(body) || !isRecord(body)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  if ('error' in body && body.error != null) throw rpcError(body.error)
  if (!('result' in body)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  return body.result
}

export function configuredEvmGasApiOrigin(): string {
  if (typeof __EVM_GAS_API_ORIGIN__ !== 'string') return ''
  return __EVM_GAS_API_ORIGIN__.trim().replace(/\/+$/, '')
}

/**
 * JSON-RPC client for the gas worker. Idempotent methods retry once.
 * `eth_sendUserOperation` never retries. The circuit breaker is per chain and in memory.
 */
export class EvmGasWorkerClient {
  private readonly origin: string
  private readonly fetchImpl: typeof fetch | undefined
  private readonly now: () => number
  private readonly circuits = new Map<string, CircuitState>()
  private readonly dedup = new Map<string, DedupPromise<unknown>>()
  private readonly attempts = new LatestAttempt()
  private latestKey = ''
  private latestId = 0
  private nextId = 1

  constructor(options: EvmGasWorkerClientOptions) {
    this.origin = options.origin.trim().replace(/\/+$/, '')
    this.fetchImpl = options.fetch
    this.now = options.now ?? Date.now
  }

  isDegraded(chainId: string): boolean {
    const circuit = this.circuits.get(chainId)
    return circuit != null && circuit.openedUntil > this.now()
  }

  request(
    method: string,
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    options: EvmGasWorkerCallOptions
  ): Promise<EvmGasWorkerResponse> {
    const attempt = this.attemptFor(options.latestKey)
    const dedupKey = JSON.stringify([
      options.chainId,
      method,
      params,
      options.bypassCircuit === true
    ])
    const gate = this.dedup.get(dedupKey) ?? new DedupPromise<unknown>()
    this.dedup.set(dedupKey, gate)
    const dropped = (): EvmGasWorkerResponse => Object.freeze({ stale: true })
    return gate
      .run(() => this.requestWithRetry(method, params, options))
      .then(result => {
        if (attempt !== null && !this.attempts.isCurrent(attempt)) return dropped()
        return Object.freeze({ stale: false, result })
      })
      .catch(error => {
        if (attempt !== null && !this.attempts.isCurrent(attempt)) return dropped()
        throw error
      })
      .finally(() => {
        if (!gate.isPending) this.dedup.delete(dedupKey)
      })
  }

  private attemptFor(key: string | undefined): number | null {
    if (key === undefined) return null
    if (key !== this.latestKey) {
      this.latestKey = key
      this.latestId = this.attempts.begin()
    }
    return this.latestId
  }

  private async requestWithRetry(
    method: string,
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    options: EvmGasWorkerCallOptions
  ): Promise<unknown> {
    const methodClass = evmGasWorkerMethodClass(method)
    if (!methodClass) throw new GasWorkerError('policy', 'USDC fee payment was rejected.')
    const idempotent = method !== 'eth_sendUserOperation'
    for (let attempt = 0; attempt <= EVM_GAS_RETRY_LIMIT; attempt += 1) {
      if (callerAborted(options.signal)) {
        throw options.signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      }
      try {
        return await this.requestOnce(method, params, options, methodClass)
      } catch (error) {
        if (callerAborted(options.signal)) throw error
        const workerError = asWorkerError(error, this.now())
        if (options.recordCircuit !== false) this.recordFailure(options.chainId, workerError)
        const delay = workerError.retryAfterMs ?? backoffMs()
        const canRetry = idempotent && workerError.retryable && attempt < EVM_GAS_RETRY_LIMIT
        if (!canRetry || options.deadlineAt - this.now() <= delay) throw workerError
        await waitForDelayOrAbort(delay, options.signal)
      }
    }
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }

  private async requestOnce(
    method: string,
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    options: EvmGasWorkerCallOptions,
    methodClass: NonNullable<ReturnType<typeof evmGasWorkerMethodClass>>
  ): Promise<unknown> {
    if (!options.bypassCircuit && this.isDegraded(options.chainId)) {
      throw new GasWorkerError('degraded', 'USDC fee payment is unavailable.')
    }
    if (!this.origin) {
      throw new GasWorkerError('unavailable', 'USDC fee payment is unavailable.')
    }
    const remaining = options.deadlineAt - this.now()
    if (remaining <= 0) {
      throw new GasWorkerError('timeout', 'Request timed out.', { retryable: true })
    }
    const timeoutMs = Math.min(evmGasBackgroundFetchTimeoutMs(methodClass), remaining)
    const url = `${this.origin}/v1/chains/${options.numericChainId}/rpc`
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      throw new GasWorkerError('policy', 'USDC fee payment was rejected.')
    }
    if (parsedUrl.search.length > 0) {
      throw new GasWorkerError('policy', 'USDC fee payment was rejected.')
    }
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId++,
        method,
        params
      }),
      timeoutMs,
      signal: options.signal,
      maxBytes: 1024 * 1024,
      ...(this.fetchImpl ? { fetcher: this.fetchImpl } : {})
    })
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
    }
    const result = parseGasWorkerResult(body)
    this.recordSuccess(options.chainId)
    return result
  }

  private recordSuccess(chainId: string): void {
    if (!this.circuits.has(chainId)) return
    this.circuits.set(chainId, { failures: [], openedUntil: 0 })
  }

  private recordFailure(chainId: string, error: GasWorkerError): void {
    if (!error.retryable || error.kind === 'degraded' || error.kind === 'policy') return
    const now = this.now()
    const current = this.circuits.get(chainId) ?? { failures: [], openedUntil: 0 }
    const failures = current.failures.filter(at => now - at <= EVM_GAS_CIRCUIT_WINDOW_MS)
    failures.push(now)
    if (failures.length >= EVM_GAS_CIRCUIT_FAILURES) {
      this.circuits.set(chainId, {
        failures: [],
        openedUntil: now + EVM_GAS_CIRCUIT_COOLDOWN_MS
      })
      return
    }
    this.circuits.set(chainId, { failures, openedUntil: current.openedUntil })
  }
}
