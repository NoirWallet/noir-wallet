import {
  FetchHttpError,
  FetchTimeoutError,
  fetchJsonWithTimeout,
  jsonRequestInit
} from '@/lib/fetch-utils'
import {
  STATUS_AUTH_CHALLENGE_PATH,
  STATUS_AUTH_VERIFY_PATH,
  STATUS_MAX_BYTES,
  STATUS_OWNER_PATH,
  STATUS_TIMEOUT_MS
} from '../constants'
import type { OneClickOrder, OneClickViewer } from '@/core/transactions/domain/one-click-order'

export interface OneClickChallenge {
  readonly id: string
  readonly message: string
  readonly expiresAt: number
  readonly near?: { readonly recipient: string; readonly nonce: Uint8Array<ArrayBuffer> }
}

const STATEMENT = 'Rhea 1Click Order Status Read Authorization v1'
const SIGNING_METHODS = {
  evm: ['personal_sign'],
  solana: ['signMessage', 'solana_signMessage'],
  near: ['NEP-413'],
  btc: ['signMessage', 'bip322-simple', 'btc_signMessage'],
  zcash: ['signmessage', 'signMessage', 'zcash_signMessage']
} as const satisfies Record<OneClickViewer['chainFamily'], readonly string[]>

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid 1Click authorization response')
  }
  return value as Record<string, unknown>
}

export function parseOneClickChallenge(
  value: unknown,
  family: OneClickViewer['chainFamily'],
  now: number
): OneClickChallenge {
  const data = record(record(value).data)
  const input = record(data.signingInput)
  const methods: readonly string[] = SIGNING_METHODS[family]
  const expiresAt = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : NaN
  if (
    typeof data.challengeId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(data.challengeId) ||
    typeof data.signingMethod !== 'string' ||
    !methods.includes(data.signingMethod) ||
    typeof input.message !== 'string' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now
  ) {
    throw new Error('Invalid 1Click signing challenge')
  }
  if (family === 'near') {
    if (
      input.message !== STATEMENT ||
      typeof input.recipient !== 'string' ||
      !/^[a-z0-9._-]{2,64}$/.test(input.recipient) ||
      typeof input.nonce !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=$/.test(input.nonce)
    ) {
      throw new Error('Invalid 1Click NEAR signing input')
    }
    const nonce = Uint8Array.from(atob(input.nonce), character => character.charCodeAt(0))
    return {
      id: data.challengeId,
      message: input.message,
      expiresAt,
      near: { recipient: input.recipient, nonce }
    }
  }
  const prefix = `${STATEMENT}\nNonce: `
  const nonce = input.message.slice(prefix.length)
  if (!input.message.startsWith(prefix) || !/^[a-zA-Z0-9_+/=-]{16,256}$/.test(nonce)) {
    throw new Error('Invalid 1Click order status message')
  }
  return { id: data.challengeId, message: input.message, expiresAt }
}

export class OneClickStatusApi {
  private readonly backoff = new Map<string, { until: number; interval: number }>()

  constructor(
    private readonly request = fetchJsonWithTimeout,
    private readonly now = Date.now
  ) {}

  private async requestStatus(url: URL, init: RequestInit): Promise<unknown> {
    try {
      return await this.request(url, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        maxBytes: STATUS_MAX_BYTES,
        timeoutMs: STATUS_TIMEOUT_MS
      })
    } catch (error) {
      if (error instanceof FetchHttpError) throw new FetchHttpError(error.status, '')
      throw error
    }
  }

  challenge(endpoint: string, viewer: OneClickViewer): Promise<unknown> {
    return this.requestStatus(
      new URL(STATUS_AUTH_CHALLENGE_PATH, endpoint),
      jsonRequestInit(
        { method: 'POST' },
        { chainFamily: viewer.chainFamily, walletAddress: viewer.walletAddress }
      )
    )
  }

  async verify(
    endpoint: string,
    challengeId: string,
    proof: Record<string, string>
  ): Promise<string> {
    const response = await this.requestStatus(
      new URL(STATUS_AUTH_VERIFY_PATH, endpoint),
      jsonRequestInit({ method: 'POST' }, { challengeId, proof })
    )
    const token = record(record(response).data).token
    if (typeof token !== 'string' || !/^[a-zA-Z0-9._~+\/=-]{1,8192}$/.test(token)) {
      throw new Error('Invalid 1Click status token')
    }
    return token
  }

  async query(
    endpoint: string,
    token: string,
    order: Pick<OneClickOrder, 'depositAddress' | 'depositMemo'>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const query = new URL(`${endpoint}${STATUS_OWNER_PATH}`)
    query.searchParams.set('depositAddress', order.depositAddress)
    if (order.depositMemo !== undefined) query.searchParams.set('depositMemo', order.depositMemo)
    const status = await this.requestStatus(query, {
      headers: { Authorization: `Bearer ${token}` },
      signal
    })
    this.backoff.delete(endpoint)
    return status
  }

  isBackingOff(endpoint: string): boolean {
    return (this.backoff.get(endpoint)?.until ?? 0) > this.now()
  }

  handleQueryError(endpoint: string, error: unknown): null {
    if (
      error instanceof FetchTimeoutError ||
      (error instanceof FetchHttpError && [502, 503].includes(error.status))
    ) {
      const last = this.backoff.get(endpoint)?.interval ?? 15_000
      const interval = Math.min(last * 2, 5 * 60_000)
      this.backoff.set(endpoint, { until: this.now() + interval, interval })
      return null
    }
    if (error instanceof FetchHttpError && [401, 404].includes(error.status)) return null
    throw error
  }
}
