import type { NearAccessKeySigner } from './access-keys'

export type NearAccountCreationKind = 'named' | 'implicit'

export type NearCreationAccessObservation =
  | 'missing-account'
  | 'full-access'
  | 'present'
  | 'unknown'

export type NearCreationAccountPresence = Exclude<NearCreationAccessObservation, 'full-access'>

export type NearCreationTransactionState =
  | 'unknown'
  | 'confirming'
  | 'failed'
  | 'final'
  | 'unavailable'

export function combineNearCreationObservations(
  observations: readonly NearCreationAccessObservation[]
): NearCreationAccessObservation {
  if (observations.length === 0 || observations.some(item => item === 'unknown')) return 'unknown'
  if (observations.every(item => item === 'full-access')) return 'full-access'
  if (observations.every(item => item === 'missing-account')) return 'missing-account'
  if (observations.some(item => item === 'missing-account')) return 'unknown'
  return 'present'
}

export type NearAccountCreationRejectionReason =
  | 'evm-address'
  | 'private-execution-address'
  | 'named-account'
  | 'implicit-account'
  | 'ml-dsa-implicit'
  | 'implicit-key-mismatch'

const CREATE_SERVER_MESSAGE_MAX_CHARS = 300

export function parseNearAccountCreateServerMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value.trim().slice(0, CREATE_SERVER_MESSAGE_MAX_CHARS) || null
}

export type NearAccountCreationResult =
  | { readonly status: 'available' }
  | { readonly status: 'taken' }
  | { readonly status: 'created'; readonly accountId: string }
  | { readonly status: 'confirming'; readonly nearAccountId: string }
  | { readonly status: 'pending'; readonly nearAccountId: string }
  | { readonly status: 'rejected'; readonly message?: string }
  | { readonly status: 'unavailable'; readonly message?: string }
  | { readonly status: 'timeout' }
  | { readonly status: 'invalid'; readonly reason: NearAccountCreationRejectionReason }
  | { readonly status: 'unsupported' }
  | { readonly status: 'idle' }
  | { readonly status: 'abandoned' }

export interface NearAccountScope {
  readonly walletId: string
  readonly accountId: string
}

export interface NearNamedAccountRequest extends NearAccountScope {
  readonly nearAccountId: string
}

export interface NearAccountCreationIntentKey {
  readonly scheme: 'ed25519' | 'ml-dsa-65'
  readonly publicKey: string
  readonly signer: NearAccessKeySigner
}

export interface NearAccountCreationIntent extends NearAccountScope {
  readonly version: 1 | 2
  readonly network: 'mainnet'
  readonly kind: NearAccountCreationKind
  readonly nearAccountId: string
  readonly keys: readonly NearAccountCreationIntentKey[]
  readonly implicitAddress: string | null
  readonly phase: 'unsent' | 'submitted' | 'rejected'
  readonly transactionHash: string | null
  readonly signerId: string | null
  readonly startedAt: number
  readonly submittedAt: number | null
}
