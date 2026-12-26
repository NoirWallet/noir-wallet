import type { OneClickOrder, OneClickViewer } from '@/core/services/near-intents/one-click-order'
import { FetchHttpError, request, type RequestOptions } from '@/lib/fetch'

export type OneClickStatusRequest = (url: URL, options: RequestOptions) => Promise<unknown>

export class OneClickUnsupportedWalletError extends Error {
  readonly code = 'unsupported_wallet_type'

  constructor() {
    super('unsupported_wallet_type')
    this.name = 'OneClickUnsupportedWalletError'
  }
}

export function isOneClickUnsupportedWalletError(error: unknown): boolean {
  if (error instanceof OneClickUnsupportedWalletError) return true
  if (!(error instanceof FetchHttpError) || error.status !== 400) return false
  const detail = `${error.detail ?? ''} ${error.message}`
  return detail.includes('unsupported_wallet_type')
}

export interface OneClickChallenge {
  readonly id: string
  readonly message: string
  readonly expiresAt: number
  readonly near?: { readonly recipient: string; readonly nonce: Uint8Array<ArrayBuffer> }
}

const STATEMENT = 'Rhea 1Click Order Status Read Authorization v1'
const STATUS_REQUEST = {
  maxBytes: 1024 * 1024,
  timeoutMs: 15_000
} as const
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

const requestStatus: OneClickStatusRequest = async (url, options) => {
  const { ok, status, body, parseError } = await request(url, {
    ...options,
    responseType: 'jsonResponse'
  })
  if (!ok) {
    if (status === 400 && JSON.stringify(body).includes('unsupported_wallet_type')) {
      throw new OneClickUnsupportedWalletError()
    }
    throw new FetchHttpError(status, '')
  }
  if (parseError) throw parseError
  return body
}

export class OneClickStatusApi {
  constructor(private readonly send: OneClickStatusRequest = requestStatus) {}

  private authorize(
    endpoint: string,
    path: 'challenge' | 'verify',
    body: unknown
  ): Promise<unknown> {
    return this.send(new URL(`/api/1click/status/auth/${path}`, endpoint), {
      ...STATUS_REQUEST,
      json: body
    })
  }

  challenge(endpoint: string, viewer: OneClickViewer): Promise<unknown> {
    return this.authorize(endpoint, 'challenge', {
      chainFamily: viewer.chainFamily,
      walletAddress: viewer.walletAddress
    })
  }

  async verify(
    endpoint: string,
    challengeId: string,
    proof: Record<string, string>
  ): Promise<string> {
    const token = record(
      record(await this.authorize(endpoint, 'verify', { challengeId, proof })).data
    ).token
    if (typeof token !== 'string' || !/^[a-zA-Z0-9._~+\/=-]{1,8192}$/.test(token)) {
      throw new Error('Invalid 1Click status token')
    }
    return token
  }

  query(
    endpoint: string,
    token: string,
    order: OneClickOrder,
    signal?: AbortSignal
  ): Promise<unknown> {
    const query = new URL(`${endpoint}/status/owner`)
    query.searchParams.set('depositAddress', order.depositAddress)
    if (order.depositMemo !== undefined) query.searchParams.set('depositMemo', order.depositMemo)
    return this.send(query, {
      ...STATUS_REQUEST,
      headers: { Authorization: `Bearer ${token}` },
      signal
    })
  }
}
