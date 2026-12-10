import type { NearIntentsOrder, NearIntentsViewer } from '@/services/clients/near-intents/types'
import { DedupPromise } from '@/lib/async-utils'
import { FetchHttpError, FetchTimeoutError, type fetchJsonWithTimeout } from '@/lib/fetch-utils'
import {
  isNearIntentsUnsupportedWalletError,
  NearIntentsStatusApi,
  parseNearIntentsChallenge
} from '@/services/clients/near-intents/status'
import type { NearIntentsChallenge } from '@/services/clients/near-intents/types/near-intents'
import type { Network } from '@/types/wallet'

export interface NearIntentsAccount {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
}

export interface NearIntentsTokenScope extends NearIntentsAccount {
  readonly endpoint: string
  readonly viewer: NearIntentsViewer
}

export interface NearIntentsTokenStore {
  read(scope: NearIntentsTokenScope): Promise<string | null>
  write(scope: NearIntentsTokenScope, token: string): Promise<void>
  invalidate(scope: NearIntentsTokenScope, rejectedToken: string): Promise<void>
}

interface Options {
  readonly tokens: NearIntentsTokenStore
  readonly resolveSigner: (
    scope: NearIntentsTokenScope
  ) => Promise<((challenge: NearIntentsChallenge) => Promise<Record<string, string> | null>) | null>
  readonly now?: () => number
  readonly request?: typeof fetchJsonWithTimeout
}

export function nearIntentsTokenKey(scope: NearIntentsTokenScope): string {
  return JSON.stringify([
    scope.endpoint,
    scope.network,
    scope.walletId,
    scope.accountId,
    scope.viewer.chainFamily,
    scope.viewer.chainFamily === 'evm'
      ? scope.viewer.walletAddress.toLowerCase()
      : scope.viewer.walletAddress
  ])
}

export class NearIntentsStatusClient {
  private readonly auth = new Map<string, DedupPromise<string | null>>()
  private readonly backoff = new Map<string, { until: number; interval: number }>()
  private readonly api: NearIntentsStatusApi
  private readonly now: () => number

  constructor(private readonly options: Options) {
    this.api = new NearIntentsStatusApi(options.request)
    this.now = options.now ?? Date.now
  }

  private async getToken(
    scope: NearIntentsTokenScope,
    resolveSigner = this.options.resolveSigner
  ): Promise<string | null> {
    const key = nearIntentsTokenKey(scope)
    const pending = this.auth.get(key)
    if (pending) return pending.run(() => this.authorize(scope, resolveSigner))
    const task = new DedupPromise<string | null>()
    this.auth.set(key, task)
    try {
      return await task.run(() => this.authorize(scope, resolveSigner))
    } finally {
      this.auth.delete(key)
    }
  }

  async authorizeOwner(
    scope: NearIntentsTokenScope,
    sign: NonNullable<Awaited<ReturnType<Options['resolveSigner']>>>
  ): Promise<boolean> {
    const resolveSigner = async () => sign
    return Boolean(
      (await this.getToken(scope, resolveSigner)) ?? (await this.getToken(scope, resolveSigner))
    )
  }

  private async authorize(
    scope: NearIntentsTokenScope,
    resolveSigner: Options['resolveSigner']
  ): Promise<string | null> {
    const cached = await this.options.tokens.read(scope)
    if (cached) return cached
    const sign = await resolveSigner(scope)
    if (!sign) return null
    const challenge = parseNearIntentsChallenge(
      await this.api.challenge(scope.endpoint, scope.viewer),
      scope.viewer.chainFamily,
      this.now()
    )
    const proof = await sign(challenge)
    if (!proof) return null
    if (this.now() >= challenge.expiresAt) throw new Error('Near Intents signing challenge expired')
    const token = await this.api.verify(scope.endpoint, challenge.id, proof)
    await this.options.tokens.write(scope, token)
    return token
  }

  async query(
    scope: NearIntentsTokenScope,
    order: NearIntentsOrder,
    signal?: AbortSignal
  ): Promise<unknown | null> {
    signal?.throwIfAborted()
    if ((this.backoff.get(scope.endpoint)?.until ?? 0) > this.now()) return null
    try {
      for (const attempt of [0, 1]) {
        const token = await this.getToken(scope)
        signal?.throwIfAborted()
        if (!token) return null
        try {
          const status = await this.api.query(scope.endpoint, token, order, signal)
          this.backoff.delete(scope.endpoint)
          return status
        } catch (error) {
          if (!(error instanceof FetchHttpError) || error.status !== 401) throw error
          await this.options.tokens.invalidate(scope, token)
          if (attempt === 1) return null
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (
        error instanceof FetchTimeoutError ||
        (error instanceof FetchHttpError && [502, 503].includes(error.status))
      ) {
        const last = this.backoff.get(scope.endpoint)?.interval ?? 15_000
        const interval = Math.min(last * 2, 5 * 60_000)
        this.backoff.set(scope.endpoint, { until: this.now() + interval, interval })
        return null
      }
      if (error instanceof FetchHttpError && [401, 404].includes(error.status)) return null
      if (isNearIntentsUnsupportedWalletError(error)) {
        return Object.freeze({ status: 'FAILED', code: 'unsupported_wallet_type' })
      }
      throw error
    }
    return null
  }
}
