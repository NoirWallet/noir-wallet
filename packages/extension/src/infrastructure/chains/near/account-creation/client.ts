import { isNearNamedAccountId } from '@/core/chains/near/account-name'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearBase58
} from '@/core/chains/near/identifiers'
import { parseNearAnyPublicKey, type NearPublicKey } from '@/core/chains/near/keys/public-key'
import { nearAccountCreateUrl } from '@/config/near-account-creation'
import {
  FetchHttpError,
  FetchResponseTooLargeError,
  FetchTimeoutError,
  fetchJsonWithTimeout,
  jsonRequestInit
} from '@/lib/fetch-utils'

export const NEAR_ACCOUNT_CREATE_TIMEOUT_MS = 60_000
const CREATE_MAX_BYTES = 4_096

export type NearAccountCreationKind = 'named' | 'implicit'

export type NearAccountCreationRejectionReason =
  | 'evm-address'
  | 'private-execution-address'
  | 'named-account'
  | 'implicit-account'
  | 'ml-dsa-implicit'
  | 'implicit-key-mismatch'

export class NearAccountCreationRequestError extends Error {
  readonly reason: NearAccountCreationRejectionReason

  constructor(reason: NearAccountCreationRejectionReason) {
    super('NEAR account creation request is invalid')
    this.name = 'NearAccountCreationRequestError'
    this.reason = reason
  }
}

export class NearAccountCreateResponseError extends Error {
  readonly httpStatus: number

  constructor(httpStatus: number) {
    super('NEAR account create failed')
    this.name = 'NearAccountCreateResponseError'
    this.httpStatus = httpStatus
  }
}

export class NearAccountCreateInvalidResponseError extends Error {
  constructor() {
    super('NEAR account create response is invalid')
    this.name = 'NearAccountCreateInvalidResponseError'
  }
}

export class NearAccountCreateUnavailableError extends Error {
  constructor() {
    super('NEAR account create is unavailable')
    this.name = 'NearAccountCreateUnavailableError'
  }
}

export interface NearAccountCreationTarget {
  readonly kind: NearAccountCreationKind
  readonly accountId: string
  readonly publicKey: string
  readonly scheme: NearPublicKey['scheme']
}

export interface NearAccountCreateReceipt {
  readonly accountId: string
  readonly publicKey: string
  readonly transactionHash: string
  readonly signerId: string
}

export interface SubmitNearAccountCreationInput {
  readonly kind: NearAccountCreationKind
  readonly accountId: string
  readonly publicKey: string
  readonly privateExecutionAddress: string | null
  readonly url?: string
  readonly channel?: string
  readonly fetchImpl?: typeof fetch
}

type JsonRequest = (
  input: RequestInfo | URL,
  init?: Parameters<typeof fetchJsonWithTimeout>[1]
) => Promise<unknown>

export function assertNearAccountCreationTarget(input: {
  readonly kind: NearAccountCreationKind
  readonly accountId: string
  readonly publicKey: string
  readonly privateExecutionAddress: string | null
}): NearAccountCreationTarget {
  if (typeof input.accountId !== 'string' || input.accountId.toLowerCase().startsWith('0x')) {
    throw new NearAccountCreationRequestError('evm-address')
  }
  if (
    typeof input.privateExecutionAddress === 'string' &&
    input.privateExecutionAddress.length > 0 &&
    input.accountId === input.privateExecutionAddress
  ) {
    throw new NearAccountCreationRequestError('private-execution-address')
  }
  let key: NearPublicKey
  try {
    key = parseNearAnyPublicKey(input.publicKey)
  } catch {
    throw new NearAccountCreationRequestError(
      input.kind === 'implicit' ? 'implicit-account' : 'named-account'
    )
  }
  if (input.kind === 'named') {
    if (!isNearNamedAccountId(input.accountId)) {
      throw new NearAccountCreationRequestError('named-account')
    }
    return Object.freeze({
      kind: 'named',
      accountId: input.accountId,
      publicKey: key.publicKey,
      scheme: key.scheme
    })
  }
  if (key.scheme !== 'ed25519') {
    throw new NearAccountCreationRequestError('ml-dsa-implicit')
  }
  const implicitAccountId = nearImplicitAccountIdFromPublicKey(key.publicKey)
  if (!/^[0-9a-f]{64}$/.test(input.accountId) || input.accountId !== implicitAccountId) {
    throw new NearAccountCreationRequestError('implicit-key-mismatch')
  }
  return Object.freeze({
    kind: 'implicit',
    accountId: implicitAccountId,
    publicKey: key.publicKey,
    scheme: 'ed25519'
  })
}

export function parseNearAccountCreateResponse(
  body: unknown,
  expectedAccountId: string,
  expectedPublicKey: string
): NearAccountCreateReceipt {
  if (
    !isRecord(body) ||
    body.code !== 0 ||
    !exactKeys(body, ['code', 'data']) ||
    !isRecord(body.data)
  ) {
    if (isNumericCreateError(body)) throw new NearAccountCreateResponseError(200)
    throw new NearAccountCreateInvalidResponseError()
  }
  const data = body.data
  if (!exactKeys(data, ['account_id', 'public_key', 'tx_hash', 'signer_id'])) {
    throw new NearAccountCreateInvalidResponseError()
  }
  let accountId: string
  let publicKey: string
  let transactionHash: string
  let signerId: string
  try {
    accountId = parseNearAccountId(data.account_id, 'NEAR account ID')
    publicKey = parseNearAnyPublicKey(
      typeof data.public_key === 'string' ? data.public_key : ''
    ).publicKey
    transactionHash = parseNearBase58(data.tx_hash, 32, 'NEAR transaction hash')
    signerId = parseNearAccountId(data.signer_id, 'NEAR account ID')
  } catch {
    throw new NearAccountCreateInvalidResponseError()
  }
  if (accountId !== expectedAccountId || publicKey !== expectedPublicKey) {
    throw new NearAccountCreateInvalidResponseError()
  }
  return Object.freeze({ accountId, publicKey, transactionHash, signerId })
}

export async function submitNearAccountCreation(
  input: SubmitNearAccountCreationInput,
  request: JsonRequest = fetchJsonWithTimeout
): Promise<NearAccountCreateReceipt> {
  const target = assertNearAccountCreationTarget(input)
  const url = input.url ?? nearAccountCreateUrl(input.channel)
  let body: unknown
  try {
    body = await request(url, {
      ...jsonRequestInit(
        { method: 'POST', cache: 'no-store', credentials: 'omit' },
        {
          new_account_id: target.accountId,
          new_public_key: target.publicKey
        }
      ),
      timeoutMs: NEAR_ACCOUNT_CREATE_TIMEOUT_MS,
      maxBytes: CREATE_MAX_BYTES,
      fetcher: input.fetchImpl
    })
  } catch (error) {
    if (error instanceof FetchResponseTooLargeError)
      throw new NearAccountCreateInvalidResponseError()
    if (error instanceof FetchHttpError) {
      if (error.status === 408 || error.status === 429 || error.status >= 500) {
        throw new NearAccountCreateUnavailableError()
      }
      throw new NearAccountCreateResponseError(error.status)
    }
    if (error instanceof FetchTimeoutError || error instanceof TypeError) {
      throw new NearAccountCreateUnavailableError()
    }
    if (
      error instanceof NearAccountCreateResponseError ||
      error instanceof NearAccountCreateInvalidResponseError ||
      error instanceof NearAccountCreateUnavailableError ||
      error instanceof NearAccountCreationRequestError
    ) {
      throw error
    }
    throw new NearAccountCreateUnavailableError()
  }
  return parseNearAccountCreateResponse(body, target.accountId, target.publicKey)
}

function isNumericCreateError(body: unknown): boolean {
  if (!isRecord(body) || !exactKeys(body, ['code', 'message'])) return false
  return (
    typeof body.message === 'string' &&
    typeof body.code === 'number' &&
    Number.isInteger(body.code) &&
    body.code !== 0
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}
