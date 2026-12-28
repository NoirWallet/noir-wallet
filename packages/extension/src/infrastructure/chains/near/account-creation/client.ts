import { isNearNamedAccountId } from '@/core/chains/near/account-name'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearBase58
} from '@/core/chains/near/identifiers'
import { parseNearAnyPublicKey, type NearPublicKey } from '@/core/chains/near/keys/public-key'
import {
  FetchHttpError,
  FetchResponseTooLargeError,
  FetchTimeoutError,
  request,
  type RequestOptions
} from '@/lib/fetch'

const NEAR_ACCOUNT_CREATE_TIMEOUT_MS = 60_000
const CREATE_MAX_BYTES = 4_096
const CREATE_SERVER_MESSAGE_MAX_CHARS = 300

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
  readonly serverMessage: string | null

  constructor(httpStatus: number, serverMessage: string | null = null) {
    super('NEAR account create failed')
    this.name = 'NearAccountCreateResponseError'
    this.httpStatus = httpStatus
    this.serverMessage = serverMessage
  }
}

export class NearAccountCreateInvalidResponseError extends Error {
  constructor() {
    super('NEAR account create response is invalid')
    this.name = 'NearAccountCreateInvalidResponseError'
  }
}

export class NearAccountCreateUnavailableError extends Error {
  readonly serverMessage: string | null

  constructor(serverMessage: string | null = null) {
    super('NEAR account create is unavailable')
    this.name = 'NearAccountCreateUnavailableError'
    this.serverMessage = serverMessage
  }
}

export interface NearAccountCreationPublicKey {
  readonly scheme: 'ed25519' | 'ml-dsa-65'
  readonly publicKey: string
}

export interface NearAccountCreationTarget {
  readonly kind: NearAccountCreationKind
  readonly accountId: string
  readonly publicKeys: readonly NearAccountCreationPublicKey[]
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
  readonly publicKeys: readonly string[]
  readonly privateExecutionAddress: string | null
  readonly fetchImpl?: typeof fetch
}

type JsonRequest = (input: RequestInfo | URL, init?: RequestOptions) => Promise<unknown>

export function parseNearAccountCreateServerMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const message = value.trim()
  if (message.length === 0) return null
  return message.length > CREATE_SERVER_MESSAGE_MAX_CHARS
    ? message.slice(0, CREATE_SERVER_MESSAGE_MAX_CHARS)
    : message
}

export function assertNearAccountCreationTarget(input: {
  readonly kind: NearAccountCreationKind
  readonly accountId: string
  readonly publicKeys: readonly string[]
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
  const publicKeys = readCreationKeys(input.kind, input.publicKeys)
  if (input.kind === 'named') {
    if (!isNearNamedAccountId(input.accountId)) {
      throw new NearAccountCreationRequestError('named-account')
    }
    return Object.freeze({
      kind: 'named',
      accountId: input.accountId,
      publicKeys
    })
  }
  const key = publicKeys[0]
  if (key === undefined || key.scheme !== 'ed25519') {
    throw new NearAccountCreationRequestError('ml-dsa-implicit')
  }
  const implicitAccountId = nearImplicitAccountIdFromPublicKey(key.publicKey)
  if (!/^[0-9a-f]{64}$/.test(input.accountId) || input.accountId !== implicitAccountId) {
    throw new NearAccountCreationRequestError('implicit-key-mismatch')
  }
  return Object.freeze({
    kind: 'implicit',
    accountId: implicitAccountId,
    publicKeys
  })
}

export function parseNearAccountCreateResponse(
  body: unknown,
  expectedAccountId: string,
  expectedPublicKeys: readonly string[]
): NearAccountCreateReceipt {
  if (
    !isRecord(body) ||
    body.code !== 0 ||
    !exactKeys(body, ['code', 'data']) ||
    !isRecord(body.data)
  ) {
    if (isNumericCreateError(body)) {
      throw new NearAccountCreateResponseError(
        200,
        parseNearAccountCreateServerMessage(isRecord(body) ? body.message : null)
      )
    }
    throw new NearAccountCreateInvalidResponseError()
  }
  const data = body.data
  if (!exactKeys(data, ['account_id', 'new_public_keys', 'tx_hash', 'signer_id'])) {
    throw new NearAccountCreateInvalidResponseError()
  }
  let accountId: string
  let publicKeys: readonly string[]
  let expectedKeys: readonly string[]
  let transactionHash: string
  let signerId: string
  try {
    accountId = parseNearAccountId(data.account_id, 'NEAR account ID')
    publicKeys = canonicalCreationPublicKeys(data.new_public_keys)
    expectedKeys = canonicalCreationPublicKeys(expectedPublicKeys)
    transactionHash = parseNearBase58(data.tx_hash, 32, 'NEAR transaction hash')
    signerId = parseNearAccountId(data.signer_id, 'NEAR account ID')
  } catch {
    throw new NearAccountCreateInvalidResponseError()
  }
  if (
    accountId !== expectedAccountId ||
    publicKeys.length !== expectedKeys.length ||
    publicKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new NearAccountCreateInvalidResponseError()
  }
  const publicKey = publicKeys[0]
  if (publicKey === undefined) throw new NearAccountCreateInvalidResponseError()
  return Object.freeze({ accountId, publicKey, transactionHash, signerId })
}

export async function submitNearAccountCreation(
  input: SubmitNearAccountCreationInput,
  send: JsonRequest = requestNearAccountCreate
): Promise<NearAccountCreateReceipt> {
  const target = assertNearAccountCreationTarget(input)
  const url = `${__SERVICE_CONFIG__.noirApiUrl}/v1/near/accounts/create`
  let body: unknown
  try {
    body = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        new_account_id: target.accountId,
        new_public_keys: target.publicKeys.map(key => key.publicKey)
      }),
      timeoutMs: NEAR_ACCOUNT_CREATE_TIMEOUT_MS,
      maxBytes: CREATE_MAX_BYTES,
      fetcher: input.fetchImpl
    })
  } catch (error) {
    if (error instanceof FetchResponseTooLargeError)
      throw new NearAccountCreateInvalidResponseError()
    if (error instanceof FetchHttpError) {
      const serverMessage = readNearAccountCreateHttpMessage(error)
      if (error.status === 408 || error.status === 429 || error.status >= 500) {
        throw new NearAccountCreateUnavailableError(serverMessage)
      }
      throw new NearAccountCreateResponseError(error.status, serverMessage)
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
  return parseNearAccountCreateResponse(
    body,
    target.accountId,
    target.publicKeys.map(key => key.publicKey)
  )
}

function readCreationKeys(
  kind: NearAccountCreationKind,
  publicKeys: readonly string[]
): readonly NearAccountCreationPublicKey[] {
  if (!Array.isArray(publicKeys) || publicKeys.length === 0 || publicKeys.length > 2) {
    throw new NearAccountCreationRequestError(
      kind === 'implicit' ? 'implicit-account' : 'named-account'
    )
  }
  const parsed: NearPublicKey[] = []
  for (const value of publicKeys) {
    try {
      parsed.push(parseNearAnyPublicKey(value))
    } catch {
      throw new NearAccountCreationRequestError(
        kind === 'implicit' ? 'implicit-account' : 'named-account'
      )
    }
  }
  if (kind === 'implicit') {
    if (parsed.some(key => key.scheme === 'ml-dsa-65')) {
      throw new NearAccountCreationRequestError('ml-dsa-implicit')
    }
    if (parsed.length !== 1 || parsed[0]?.scheme !== 'ed25519') {
      throw new NearAccountCreationRequestError('implicit-account')
    }
    return Object.freeze([Object.freeze({ scheme: 'ed25519', publicKey: parsed[0].publicKey })])
  }
  const ed25519 = parsed.filter(key => key.scheme === 'ed25519')
  const mlDsa = parsed.filter(key => key.scheme === 'ml-dsa-65')
  if (ed25519.length !== 1 || mlDsa.length > 1 || ed25519.length + mlDsa.length !== parsed.length) {
    throw new NearAccountCreationRequestError('named-account')
  }
  const ed25519Key = ed25519[0]
  if (ed25519Key === undefined) throw new NearAccountCreationRequestError('named-account')
  return Object.freeze([
    Object.freeze({ scheme: 'ed25519', publicKey: ed25519Key.publicKey }),
    ...mlDsa.map(key => Object.freeze({ scheme: 'ml-dsa-65' as const, publicKey: key.publicKey }))
  ])
}

function canonicalCreationPublicKeys(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2) {
    throw new NearAccountCreateInvalidResponseError()
  }
  const parsed: NearPublicKey[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new NearAccountCreateInvalidResponseError()
    parsed.push(parseNearAnyPublicKey(item))
  }
  const ed25519 = parsed.filter(key => key.scheme === 'ed25519')
  const mlDsa = parsed.filter(key => key.scheme === 'ml-dsa-65')
  if (ed25519.length !== 1 || mlDsa.length > 1 || ed25519.length + mlDsa.length !== parsed.length) {
    throw new NearAccountCreateInvalidResponseError()
  }
  const ed25519Key = ed25519[0]
  if (ed25519Key === undefined) throw new NearAccountCreateInvalidResponseError()
  return [ed25519Key.publicKey, ...mlDsa.map(key => key.publicKey)]
}

async function requestNearAccountCreate(
  input: RequestInfo | URL,
  init?: RequestOptions
): Promise<unknown> {
  const decoded = await request(input, {
    ...init,
    responseType: 'jsonResponse',
    acceptHttpErrors: true
  })
  if (decoded.ok) {
    if (decoded.parseError) throw decoded.parseError
    return decoded.body
  }
  const serverMessage = readNearAccountCreateBodyMessage(decoded.body)
  if (decoded.status === 408 || decoded.status === 429 || decoded.status >= 500) {
    throw new NearAccountCreateUnavailableError(serverMessage)
  }
  throw new NearAccountCreateResponseError(decoded.status, serverMessage)
}

function readNearAccountCreateBodyMessage(body: unknown): string | null {
  return parseNearAccountCreateServerMessage(isRecord(body) ? body.message : null)
}

function readNearAccountCreateHttpMessage(error: FetchHttpError): string | null {
  if (typeof error.detail !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(error.detail)
    if (isRecord(parsed)) return readNearAccountCreateBodyMessage(parsed)
  } catch {
    // Fetch already extracts a JSON message into detail when the body parses.
  }
  return parseNearAccountCreateServerMessage(error.detail)
}

function isNumericCreateError(body: unknown): boolean {
  if (!isRecord(body)) return false
  return typeof body.code === 'number' && Number.isInteger(body.code) && body.code !== 0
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
