import type {
  NearAccountCreationIntent,
  NearAccountCreationIntentKey,
  NearAccountCreationKind,
  NearAccountScope
} from '@/core/chains/near/account-creation'
import { parseNearAccessKeyRecord } from '@/core/chains/near/access-keys'
import { parseNearAccountId, parseNearBase58 } from '@/core/chains/near/identifiers'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'

export const NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY = 'nearAccountCreationIntents.v1'
export const MAX_NEAR_ACCOUNT_CREATION_INTENTS = 64

export interface NearAccountCreationIntentReader {
  get(key: string): Promise<unknown>
}

export async function readNearAccountCreationIntents(
  storage: NearAccountCreationIntentReader
): Promise<NearAccountCreationIntent[]> {
  const stored = await storage.get(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY)
  if (stored === undefined || stored === null) return []
  if (!isRecord(stored) || stored.version !== 1 || !Array.isArray(stored.intents)) return []
  if (stored.intents.length > MAX_NEAR_ACCOUNT_CREATION_INTENTS) return []
  return stored.intents.flatMap(item => {
    const parsed = parseNearAccountCreationIntent(item)
    return parsed ? [parsed] : []
  })
}

const LEGACY_INTENT_FIELDS = [
  'version',
  'network',
  'walletId',
  'accountId',
  'kind',
  'nearAccountId',
  'publicKey',
  'scheme',
  'implicitAddress',
  'signer',
  'phase',
  'transactionHash',
  'signerId',
  'startedAt',
  'submittedAt'
] as const

const BATCH_INTENT_FIELDS = [
  'version',
  'network',
  'walletId',
  'accountId',
  'kind',
  'nearAccountId',
  'keys',
  'implicitAddress',
  'phase',
  'transactionHash',
  'signerId',
  'startedAt',
  'submittedAt'
] as const

export function parseNearAccountCreationIntent(value: unknown): NearAccountCreationIntent | null {
  if (!isRecord(value)) return null
  if (value.version === 1 && exactIntentFields(value, LEGACY_INTENT_FIELDS)) {
    return parseLegacyIntent(value)
  }
  if (value.version === 2 && exactIntentFields(value, BATCH_INTENT_FIELDS)) {
    return parseBatchIntent(value)
  }
  return null
}

function parseLegacyIntent(value: Record<string, unknown>): NearAccountCreationIntent | null {
  const envelope = parseIntentEnvelope(value)
  if (!envelope) return null
  const key = parseIntentKey(value, envelope.walletId, envelope.accountId, envelope.nearAccountId)
  if (!key) return null
  return Object.freeze({ version: 1, ...envelope, keys: Object.freeze([key]) })
}

function parseBatchIntent(value: Record<string, unknown>): NearAccountCreationIntent | null {
  const envelope = parseIntentEnvelope(value)
  if (!envelope || !Array.isArray(value.keys) || value.keys.length < 1 || value.keys.length > 2) {
    return null
  }
  const keys: NearAccountCreationIntentKey[] = []
  for (const item of value.keys) {
    if (!isRecord(item) || !exactIntentFields(item, ['scheme', 'publicKey', 'signer'])) return null
    const key = parseIntentKey(item, envelope.walletId, envelope.accountId, envelope.nearAccountId)
    if (!key) return null
    keys.push(key)
  }
  if (!acceptedBatchKeys(envelope.kind, keys)) return null
  return Object.freeze({ version: 2, ...envelope, keys: Object.freeze(keys) })
}

function acceptedBatchKeys(
  kind: NearAccountCreationKind,
  keys: readonly NearAccountCreationIntentKey[]
): boolean {
  if (kind === 'implicit') return keys.length === 1 && keys[0]?.scheme === 'ed25519'
  if (keys.length === 1) return keys[0]?.scheme === 'ed25519'
  return keys[0]?.scheme === 'ed25519' && keys[1]?.scheme === 'ml-dsa-65'
}

function parseIntentEnvelope(
  value: Record<string, unknown>
): Omit<NearAccountCreationIntent, 'version' | 'keys'> | null {
  if (value.network !== 'mainnet') return null
  if (value.kind !== 'named' && value.kind !== 'implicit') return null
  if (value.phase !== 'unsent' && value.phase !== 'submitted' && value.phase !== 'rejected') {
    return null
  }
  if (typeof value.walletId !== 'string' || typeof value.accountId !== 'string') return null
  if (typeof value.nearAccountId !== 'string') return null
  try {
    const nearAccountId = parseNearAccountId(value.nearAccountId, 'NEAR account ID')
    const implicitAddress = parseStoredImplicitAddress(value.implicitAddress)
    const transactionHash = parseNullableHash(value.transactionHash)
    const signerId = parseNullableAccount(value.signerId)
    const startedAt = parseTime(value.startedAt)
    const submittedAt = value.submittedAt === null ? null : parseTime(value.submittedAt)
    const submitted = value.phase === 'submitted'
    if (submitted !== (transactionHash !== null && signerId !== null && submittedAt !== null)) {
      return null
    }
    return Object.freeze({
      network: 'mainnet',
      walletId: value.walletId,
      accountId: value.accountId,
      kind: value.kind,
      nearAccountId,
      implicitAddress,
      phase: value.phase,
      transactionHash,
      signerId,
      startedAt,
      submittedAt
    })
  } catch {
    return null
  }
}

function parseIntentKey(
  value: Record<string, unknown>,
  walletId: string,
  accountId: string,
  nearAccountId: string
): NearAccountCreationIntentKey | null {
  if (typeof value.publicKey !== 'string') return null
  if (value.scheme !== 'ed25519' && value.scheme !== 'ml-dsa-65') return null
  try {
    const key = parseNearAnyPublicKey(value.publicKey)
    if (key.scheme !== value.scheme) return null
    const parsed = parseNearAccessKeyRecord({
      walletId,
      accountId,
      chainId: 'near:mainnet',
      nearAccountId,
      scheme: value.scheme,
      publicKey: value.publicKey,
      ...(key.scheme === 'ml-dsa-65' ? { publicKeyHash: key.publicKeyHash } : {}),
      signer: value.signer,
      addedAt: 1
    })
    if (parsed.signer.kind !== 'account' && parsed.signer.kind !== 'wallet-seed') return null
    return Object.freeze({
      scheme: parsed.scheme,
      publicKey: parsed.publicKey,
      signer: Object.freeze(
        parsed.signer.kind === 'account'
          ? ({ kind: 'account' } as const)
          : ({ kind: 'wallet-seed', accountIndex: parsed.signer.accountIndex } as const)
      )
    })
  } catch {
    return null
  }
}

function exactIntentFields(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every(key => actual.includes(key))
}

function parseStoredImplicitAddress(value: unknown): string | null {
  if (value === null) return null
  const accountId = parseNearAccountId(value, 'NEAR implicit account')
  if (!/^[0-9a-f]{64}$/.test(accountId)) throw new Error('NEAR implicit account is invalid')
  return accountId
}

function parseNullableHash(value: unknown): string | null {
  if (value === null) return null
  return parseNearBase58(value, 32, 'NEAR transaction hash')
}

function parseNullableAccount(value: unknown): string | null {
  if (value === null) return null
  return parseNearAccountId(value, 'NEAR account ID')
}

function parseTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error('NEAR account creation time is invalid')
  }
  return value
}

export function matchesNearAccountCreationScope(
  intent: NearAccountScope,
  scope: NearAccountScope
): boolean {
  return intent.walletId === scope.walletId && intent.accountId === scope.accountId
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
