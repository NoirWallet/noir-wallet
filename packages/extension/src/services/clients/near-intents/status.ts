import { formatUnits } from 'viem'
import type {
  NearIntentsOrder,
  NearIntentsViewer,
  SwapStatus,
  SwapStatusType
} from '@/services/clients/near-intents/types'
import { FetchHttpError, fetchJsonWithTimeout } from '@/lib/fetch-utils'
import {
  challengeStatus,
  queryOwnerStatus,
  verifyStatus
} from '@/services/clients/near-intents/api'
import type { NearIntentsChallenge } from './types/near-intents'
import { readNearIntentsQuoteString, readNearIntentsRawAmount } from './fields'

const SWAP_STATUS_TYPES = Object.freeze([
  'KNOWN_DEPOSIT_TX',
  'PENDING_DEPOSIT',
  'INCOMPLETE_DEPOSIT',
  'PROCESSING',
  'SUCCESS',
  'REFUNDED',
  'FAILED'
] as const satisfies readonly SwapStatusType[])

const STATEMENT = 'Rhea 1Click Order Status Read Authorization v1'
const SIGNING_METHODS = {
  evm: ['personal_sign'],
  solana: ['signMessage', 'solana_signMessage'],
  near: ['NEP-413'],
  btc: ['signMessage', 'bip322-simple', 'btc_signMessage'],
  zcash: ['signmessage', 'signMessage', 'zcash_signMessage']
} as const satisfies Record<NearIntentsViewer['chainFamily'], readonly string[]>

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid Near Intents authorization response')
  }
  return value as Record<string, unknown>
}

export function parseNearIntentsChallenge(
  value: unknown,
  family: NearIntentsViewer['chainFamily'],
  now: number
): NearIntentsChallenge {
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
    throw new Error('Invalid Near Intents signing challenge')
  }
  if (family === 'near') {
    if (
      input.message !== STATEMENT ||
      typeof input.recipient !== 'string' ||
      !/^[a-z0-9._-]{2,64}$/.test(input.recipient) ||
      typeof input.nonce !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=$/.test(input.nonce)
    ) {
      throw new Error('Invalid Near Intents NEAR signing input')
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
    throw new Error('Invalid Near Intents order status message')
  }
  return { id: data.challengeId, message: input.message, expiresAt }
}

export class NearIntentsUnsupportedWalletError extends Error {
  readonly code = 'unsupported_wallet_type'

  constructor() {
    super('unsupported_wallet_type')
    this.name = 'NearIntentsUnsupportedWalletError'
  }
}

export function isNearIntentsUnsupportedWalletError(error: unknown): boolean {
  if (error instanceof NearIntentsUnsupportedWalletError) return true
  if (!(error instanceof FetchHttpError) || error.status !== 400) return false
  const detail = `${error.detail ?? ''} ${error.message}`
  return detail.includes('unsupported_wallet_type')
}

export class NearIntentsStatusApi {
  private readonly statusRequest: typeof fetchJsonWithTimeout

  constructor(private readonly request = fetchJsonWithTimeout) {
    this.statusRequest = async (url, init) => {
      try {
        return await this.request(url, init)
      } catch (error) {
        if (isNearIntentsUnsupportedWalletError(error))
          throw new NearIntentsUnsupportedWalletError()
        throw error
      }
    }
  }

  challenge(endpoint: string, viewer: NearIntentsViewer): Promise<unknown> {
    return challengeStatus(endpoint, viewer, this.statusRequest)
  }

  async verify(
    endpoint: string,
    challengeId: string,
    proof: Record<string, string>
  ): Promise<string> {
    const token = record(
      record(await verifyStatus(endpoint, challengeId, proof, this.statusRequest)).data
    ).token
    if (typeof token !== 'string' || !/^[a-zA-Z0-9._~+\/=-]{1,8192}$/.test(token)) {
      throw new Error('Invalid Near Intents status token')
    }
    return token
  }

  query(
    endpoint: string,
    token: string,
    order: NearIntentsOrder,
    signal?: AbortSignal
  ): Promise<unknown> {
    return queryOwnerStatus(endpoint, token, order, signal, this.statusRequest)
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readOptionalQuoteString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : readNearIntentsQuoteString(value, label)
}

function readOptionalStatusAmount(value: unknown): string | undefined {
  return value === undefined || value === null || value === ''
    ? undefined
    : readNearIntentsQuoteString(value, 'formatted status output amount')
}

function readOptionalExplorerUrl(value: unknown, label: string): string | undefined {
  return value === undefined || value === '' ? undefined : readNearIntentsQuoteString(value, label)
}

function readStatusTransactionHashes(
  value: unknown,
  label: string
): Array<{ hash: string; explorerUrl?: string }> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  const hashes = value.map((entry, index) => {
    if (!isPlainRecord(entry)) throw new Error(`Invalid Near Intents ${label}`)
    const hash = readNearIntentsQuoteString(entry.hash, `${label}[${index}].hash`)
    const explorerUrl = readOptionalExplorerUrl(entry.explorerUrl, `${label}[${index}].explorerUrl`)
    return Object.freeze({ hash, ...(explorerUrl === undefined ? {} : { explorerUrl }) })
  })
  if (new Set(hashes.map(entry => entry.hash)).size !== hashes.length) {
    throw new Error(`Invalid Near Intents ${label}`)
  }
  return hashes
}

export function parseSwapStatusResponse(value: unknown, outputDecimals?: number): SwapStatus {
  if (!isPlainRecord(value)) throw new Error('Invalid Near Intents status response')
  const rheaStatusCandidate = value.status_response
  if (
    rheaStatusCandidate !== undefined &&
    rheaStatusCandidate !== null &&
    !isPlainRecord(rheaStatusCandidate)
  ) {
    throw new Error('Invalid Near Intents RHEA status response')
  }
  const rheaStatus = isPlainRecord(rheaStatusCandidate) ? rheaStatusCandidate : undefined
  const returnedStatus = value.status ?? rheaStatus?.status ?? 'PENDING_DEPOSIT'
  const rawStatus = returnedStatus === 'COMPLETED' ? 'SUCCESS' : returnedStatus
  if (typeof rawStatus !== 'string' || !SWAP_STATUS_TYPES.includes(rawStatus as SwapStatusType)) {
    throw new Error('Invalid Near Intents status')
  }
  const detailsCandidate = value.swapDetails ?? rheaStatus?.swapDetails
  const details = detailsCandidate === undefined ? undefined : detailsCandidate
  if (details !== undefined && !isPlainRecord(details)) {
    throw new Error('Invalid Near Intents swap details')
  }
  const originChainTxHashes = readStatusTransactionHashes(
    details?.originChainTxHashes,
    'origin transaction hashes'
  )
  const destinationChainTxHashes = readStatusTransactionHashes(
    details?.destinationChainTxHashes,
    'destination transaction hashes'
  )
  const amountOutFormatted =
    readOptionalStatusAmount(details?.amountOutFormatted) ??
    (outputDecimals !== undefined && details?.amountOut != null && details.amountOut !== ''
      ? formatUnits(
          BigInt(readNearIntentsRawAmount(details.amountOut, 'settled output amount')),
          outputDecimals
        )
      : undefined)
  const quoteResponseCandidate =
    value.quoteResponse ?? rheaStatus?.quoteResponse ?? value.quote_response
  if (quoteResponseCandidate !== undefined && !isPlainRecord(quoteResponseCandidate)) {
    throw new Error('Invalid Near Intents status quote response')
  }
  const quoteRequestCandidate = quoteResponseCandidate?.quoteRequest
  if (quoteRequestCandidate !== undefined && !isPlainRecord(quoteRequestCandidate)) {
    throw new Error('Invalid Near Intents status quote request')
  }
  const originAsset = readOptionalQuoteString(
    quoteRequestCandidate?.originAsset,
    'status origin asset'
  )
  const destinationAsset = readOptionalQuoteString(
    quoteRequestCandidate?.destinationAsset,
    'status destination asset'
  )
  const swapDetails =
    amountOutFormatted === undefined &&
    originChainTxHashes === undefined &&
    destinationChainTxHashes === undefined
      ? undefined
      : Object.freeze({
          ...(amountOutFormatted === undefined ? {} : { amountOutFormatted }),
          ...(originChainTxHashes === undefined ? {} : { originChainTxHashes }),
          ...(destinationChainTxHashes === undefined ? {} : { destinationChainTxHashes })
        })
  return Object.freeze({
    status: rawStatus as SwapStatusType,
    ...(swapDetails === undefined ? {} : { swapDetails }),
    ...(originAsset === undefined ? {} : { originAsset }),
    ...(destinationAsset === undefined ? {} : { destinationAsset })
  })
}
