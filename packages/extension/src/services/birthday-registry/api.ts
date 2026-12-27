import {
  getFullZcashRecoveryBirthdayHeight,
  isValidZcashBirthdayHeight
} from '@/core/wallet/birthday-height'
import { waitForDelayOrAbort, waitForSharedPromise } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import type { Network } from '@/types'

import { NoirApiClient, NoirApiError, type NoirApiClientOptions } from '../noir-api-client'

const QUERY_PATH = '/v1/birthday/query'
const REGISTER_PATH = '/v1/birthday/register'
const REQUEST_TIMEOUT_MS = 5_000
const RATE_LIMIT_BACKOFF_MS = 500

type BirthdayIdentity = { address: string; timestamp: number }
export type BirthdayProof = BirthdayIdentity & { signature: string }
export type BirthdayRecord = BirthdayProof & { ciphertext: string }

export interface BirthdayReader {
  query: (timestamp: number) => Promise<BirthdayProof>
  open: (record: BirthdayRecord) => Promise<number>
}

export interface BirthdaySigner extends BirthdayReader {
  register: (height: number, timestamp: number) => Promise<BirthdayRecord>
}

interface BirthdayRegistryInput extends BirthdayReader {
  height?: number
  tip: number
  network: Network
  signal: AbortSignal
  register?: BirthdaySigner['register']
  isCurrent?: () => boolean
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isBirthdayIdentity(value: unknown): value is BirthdayIdentity {
  return (
    isObject(value) &&
    typeof value.address === 'string' &&
    value.address.length === 35 &&
    /^(?:t1|tm)/.test(value.address) &&
    !/[^1-9A-HJ-NP-Za-km-z]/.test(value.address) &&
    typeof value.timestamp === 'number' &&
    Number.isSafeInteger(value.timestamp) &&
    value.timestamp > 0
  )
}

function isBirthdayQuery(value: unknown): value is BirthdayProof {
  if (!isBirthdayIdentity(value) || !('signature' in value)) return false
  const { signature } = value
  if (typeof signature !== 'string') return false
  const hex = signature.startsWith('0x') ? signature.slice(2) : signature
  return (
    (hex.length === 130 && !/[^\da-fA-F]/.test(hex)) ||
    (signature.length === 88 && /^[A-Za-z0-9+/]{87}=$/.test(signature))
  )
}

function isBirthdayRecord(value: unknown): value is BirthdayRecord {
  if (!isBirthdayQuery(value) || !('ciphertext' in value)) return false
  const { ciphertext } = value
  return (
    typeof ciphertext === 'string' &&
    ciphertext.length >= 1 &&
    ciphertext.length <= 2048 &&
    !/[^\x21-\x7e]/.test(ciphertext)
  )
}

class BirthdayRegistryClient extends NoirApiClient {
  constructor(options: NoirApiClientOptions) {
    super({
      baseUrl: options.baseUrl,
      fetch: async (input, init) => {
        const response = await request(input, {
          ...init,
          fetcher: options.fetch,
          responseType: 'response',
          acceptHttpErrors: true,
          maxBytes: 8_192
        })
        if (response.status === 404 && new URL(String(input)).pathname === QUERY_PATH) {
          const contentType = response.headers.get('content-type') ?? ''
          const body: unknown = await response.clone().json()
          if (
            !/^application\/json(?:\s*;|$)/i.test(contentType) ||
            !isObject(body) ||
            body.code !== 404 ||
            typeof body.message !== 'string' ||
            !body.message.trim()
          ) {
            throw new Error('Invalid Birthday Registry response')
          }
        }
        return response
      }
    })
    if (this.origin.protocol !== 'https:') throw new Error('Birthday Registry requires HTTPS')
  }

  protected override isPublicRequest(method: string, path: string): boolean {
    if (method !== 'POST' || (path !== QUERY_PATH && path !== REGISTER_PATH)) {
      throw new Error('Invalid Birthday Registry route')
    }
    return true
  }
}

function isStatus(error: unknown, status: number): error is NoirApiError {
  return error instanceof NoirApiError && error.status === status
}

export async function syncBirthdayRegistry(
  input: BirthdayRegistryInput,
  options: NoirApiClientOptions = {}
): Promise<number | null> {
  const { signal, height, tip, network } = input
  const minimumHeight = getFullZcashRecoveryBirthdayHeight(network)
  const validHeight = (value: unknown): value is number =>
    isValidZcashBirthdayHeight(value) && value >= minimumHeight && value <= tip

  try {
    signal.throwIfAborted()
    if (!isValidZcashBirthdayHeight(tip) || tip < minimumHeight) return null
    if (height !== undefined && (!validHeight(height) || !input.register)) return null

    const client = new BirthdayRegistryClient(options)
    let address: string | undefined
    let lastTimestamp = 0
    let retriedRateLimit = false
    let retriedConflict = false

    const send = async <Result>(
      path: typeof QUERY_PATH | typeof REGISTER_PATH,
      sign: (timestamp: number) => Promise<BirthdayProof>,
      validate: (data: unknown) => data is Result
    ): Promise<Result> => {
      while (true) {
        signal.throwIfAborted()
        const timestamp = Math.max(Math.floor(Date.now() / 1_000), lastTimestamp + 1)
        lastTimestamp = timestamp
        if (input.isCurrent && !input.isCurrent()) throw new Error('Birthday Registry cancelled')
        let signed: BirthdayProof
        try {
          signed = await waitForSharedPromise(sign(timestamp), signal)
        } catch {
          throw new Error('Birthday Registry signing failed')
        }
        if (
          (input.isCurrent && !input.isCurrent()) ||
          !isBirthdayQuery(signed) ||
          signed.timestamp !== timestamp ||
          !signed.address.startsWith(network === 'mainnet' ? 't1' : 'tm') ||
          (address !== undefined && signed.address !== address)
        ) {
          throw new Error('Invalid Birthday Registry request')
        }
        address = signed.address
        const body = { address, timestamp, signature: signed.signature }
        let payload: BirthdayProof | BirthdayRecord = body
        if (path === REGISTER_PATH) {
          if (!isBirthdayRecord(signed)) throw new Error('Invalid Birthday Registry record')
          payload = { ...body, ciphertext: signed.ciphertext }
        }

        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        requestSignal.throwIfAborted()
        try {
          return await waitForSharedPromise(
            client.post(path, payload, validate, requestSignal),
            requestSignal
          )
        } catch (error) {
          requestSignal.throwIfAborted()
          if (!isStatus(error, 429) || retriedRateLimit) throw error
          retriedRateLimit = true
          await waitForDelayOrAbort(RATE_LIMIT_BACKOFF_MS, signal)
        }
      }
    }

    while (true) {
      let record: BirthdayRecord | null
      try {
        record = await send(QUERY_PATH, input.query, isBirthdayRecord)
      } catch (error) {
        if (!isStatus(error, 404) || error.code !== 404) throw error
        record = null
      }
      signal.throwIfAborted()

      let remoteHeight: number | null = null
      if (record) {
        if (record.address !== address) throw new Error('Unexpected Birthday Registry address')
        remoteHeight = await waitForSharedPromise(input.open(record), signal)
        if (!validHeight(remoteHeight)) throw new Error('Invalid Birthday Registry height')
      }
      signal.throwIfAborted()
      if (
        height === undefined ||
        !input.register ||
        (remoteHeight !== null && remoteHeight <= height)
      ) {
        return remoteHeight
      }

      const register = input.register
      try {
        const result = await send(
          REGISTER_PATH,
          timestamp => register(height, timestamp),
          isBirthdayIdentity
        )
        signal.throwIfAborted()
        if (result.address !== address || result.timestamp !== lastTimestamp) {
          throw new Error('Unexpected Birthday Registry acknowledgement')
        }
        return height
      } catch (error) {
        if (!isStatus(error, 409) || retriedConflict) throw error
        retriedConflict = true
      }
    }
  } catch {
    if (signal.aborted) throw new DOMException('Birthday Registry request aborted', 'AbortError')
    throw new Error('Birthday Registry request failed')
  }
}
