import { request } from '@/lib/fetch'
import { NOIR_API_URL } from '@/services/api/noir-api-client'

type LoginProof = {
  family?: 'zec' | 'evm' | 'near' | 'solana'
  address: string
  time: number
  signature: string
  public_key?: string
  nonce?: string
}

const ZEC_LOGIN_ADDRESS = /^[0-9a-fA-F]{66}$/
const ZEC_LOGIN_SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
const EVM_LOGIN_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const EVM_LOGIN_SIGNATURE = /^(?:0x)?[0-9a-fA-F]{130}$/
const NEAR_LOGIN_ADDRESS = /^[a-z0-9_.-]{2,64}$/
const NEAR_LOGIN_SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
const NEAR_LOGIN_PUBLIC_KEY = /^ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}$/
const NEAR_LOGIN_NONCE = /^[A-Za-z0-9+/]{43}=$/
const SOLANA_LOGIN_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const SOLANA_LOGIN_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/

/** The proof is created by the trusted keyring/Worker; this module never receives a private key. */
export class AccountTokenClient {
  constructor(
    private readonly origin: string = NOIR_API_URL,
    private readonly fetcher?: typeof fetch
  ) {
    const url = new URL(origin)
    if (
      url.protocol !== 'https:' ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      throw new Error('Account authentication requires an HTTPS origin')
    }
  }

  async login(proof: LoginProof, signal?: AbortSignal): Promise<string> {
    const family = proof.family ?? 'zec'
    const validProof =
      Number.isSafeInteger(proof.time) &&
      (family === 'evm'
        ? EVM_LOGIN_ADDRESS.test(proof.address) && EVM_LOGIN_SIGNATURE.test(proof.signature)
        : family === 'near'
          ? NEAR_LOGIN_ADDRESS.test(proof.address) &&
            NEAR_LOGIN_SIGNATURE.test(proof.signature) &&
            typeof proof.public_key === 'string' &&
            NEAR_LOGIN_PUBLIC_KEY.test(proof.public_key) &&
            typeof proof.nonce === 'string' &&
            NEAR_LOGIN_NONCE.test(proof.nonce)
          : family === 'solana'
            ? SOLANA_LOGIN_ADDRESS.test(proof.address) &&
              SOLANA_LOGIN_SIGNATURE.test(proof.signature)
            : family === 'zec' &&
              ZEC_LOGIN_ADDRESS.test(proof.address) &&
              ZEC_LOGIN_SIGNATURE.test(proof.signature))
    if (!validProof) {
      throw new TypeError('Invalid account login proof')
    }
    const url = new URL('/v1/account/token', this.origin)
    if (family === 'evm' || family === 'near' || family === 'solana') {
      url.searchParams.set('family', family)
    }
    url.searchParams.set(
      'address',
      family === 'evm' || family === 'near' ? proof.address.toLowerCase() : proof.address
    )
    url.searchParams.set('time', String(proof.time))
    url.searchParams.set('signature', proof.signature)
    if (family === 'near') {
      url.searchParams.set('public_key', proof.public_key!)
      url.searchParams.set('nonce', proof.nonce!)
    }
    const response = await request(url, {
      responseType: 'response',
      acceptHttpErrors: 'status-only',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
      ...(this.fetcher ? { fetcher: this.fetcher } : {})
    })
    if (!response.ok) throw new Error('Account authentication failed')
    const payload: unknown = await response.json()
    if (
      !isObject(payload) ||
      payload.code !== 0 ||
      !/^[0-9a-fA-F]{64}$/.test(String(payload.data))
    ) {
      throw new Error('Invalid account authentication response')
    }
    return payload.data as string
  }

  async logout(token: string, signal?: AbortSignal): Promise<void> {
    if (!/^[0-9a-fA-F]{64}$/.test(token)) throw new TypeError('Invalid account token')
    const response = await request(new URL('/v1/account/token', this.origin), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      responseType: 'response',
      acceptHttpErrors: 'status-only',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal
    })
    if (!response.ok) throw new Error('Account logout failed')
    const payload: unknown = await response.json()
    if (!isObject(payload) || payload.code !== 0) throw new Error('Account logout failed')
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
