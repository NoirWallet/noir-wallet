/**
 * Pending NEAR access-key operations.
 * The record is scoped by network, wallet, and account and contains no secrets.
 * A prepared operation is resumed after the service worker restarts.
 */
import type {
  NearAccessKeyChainId,
  NearAccessKeyScheme,
  NearAccessKeyStoragePort
} from '@/core/chains/near/access-keys'
import type { NearAccessKeyExecutionFailureCode } from '@/infrastructure/chains/near/access-keys'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'

export const NEAR_ACCESS_KEY_OPS_STORAGE_KEY = 'nearAccessKeyOps.v1'

const VERSION = 1
const MAX_TERMINAL_PER_SCOPE = 32
const MAX_TERMINAL = 128
const SECRET_FIELDS = new Set([
  'password',
  'words',
  'mnemonic',
  'vault',
  'privateKey',
  'signature',
  'phrase',
  'secret'
])

export type NearAccessKeyOpRollback = 'new-attached' | 'new-record' | 'keep-record' | 'none'
export type NearAccessKeyOpPhase = 'prepared' | 'confirmed' | 'failed' | 'cancelled'

export interface NearAccessKeyOp {
  readonly opId: string
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly keyDomainId: string
  readonly nearAccountId: string
  readonly publicKey: string
  readonly scheme: NearAccessKeyScheme
  readonly action: 'add' | 'delete'
  readonly setPrimary: boolean
  readonly rewriteNearAccountId: string | null
  readonly rollback: NearAccessKeyOpRollback
  readonly attachmentId: string | null
  readonly signingPublicKey: string
  readonly signingAccountIndex: number
  readonly targetAccountIndex: number
  readonly createdAt: number
  readonly phase: NearAccessKeyOpPhase
  readonly failureCode?: NearAccessKeyExecutionFailureCode
}

export class NearAccessKeyOpConflict extends Error {
  constructor() {
    super('operation-in-progress')
    this.name = 'NearAccessKeyOpConflict'
  }
}

export function createNearAccessKeyOpStore(
  storage: NearAccessKeyStoragePort,
  lock: <T>(operation: () => Promise<T>) => Promise<T> = withMetadataLock
) {
  return {
    read(opId: string): Promise<NearAccessKeyOp | null> {
      return lock(async () => (await readOps(storage)).find(op => op.opId === opId) ?? null)
    },
    prepared(): Promise<readonly NearAccessKeyOp[]> {
      return lock(async () =>
        Object.freeze((await readOps(storage)).filter(op => op.phase === 'prepared'))
      )
    },
    preparedFor(
      network: 'mainnet' | 'testnet',
      walletId: string,
      accountId: string
    ): Promise<NearAccessKeyOp | null> {
      return lock(async () => {
        const ops = await readOps(storage)
        return (
          ops.find(op => op.phase === 'prepared' && sameScope(op, network, walletId, accountId)) ??
          null
        )
      })
    },
    save(op: NearAccessKeyOp): Promise<void> {
      return lock(async () => {
        const ops = await readOps(storage)
        if (
          op.phase === 'prepared' &&
          ops.some(
            item =>
              item.phase === 'prepared' && sameScope(item, op.network, op.walletId, op.accountId)
          )
        ) {
          throw new NearAccessKeyOpConflict()
        }
        await writeOps(storage, trimTerminal([...ops, op]))
      })
    },
    finish(
      opId: string,
      patch: {
        readonly phase: Exclude<NearAccessKeyOpPhase, 'prepared'>
        readonly failureCode?: NearAccessKeyExecutionFailureCode
      }
    ): Promise<void> {
      return lock(async () => {
        const ops = await readOps(storage)
        const current = ops.find(op => op.opId === opId)
        if (!current || current.phase !== 'prepared') return
        const next = ops.map(op =>
          op.opId === opId
            ? Object.freeze({
                ...op,
                phase: patch.phase,
                ...(patch.failureCode === undefined ? {} : { failureCode: patch.failureCode })
              })
            : op
        )
        await writeOps(storage, trimTerminal(next))
      })
    }
  }
}

export type NearAccessKeyOpStore = ReturnType<typeof createNearAccessKeyOpStore>

function sameScope(
  op: NearAccessKeyOp,
  network: 'mainnet' | 'testnet',
  walletId: string,
  accountId: string
): boolean {
  return op.network === network && op.walletId === walletId && op.accountId === accountId
}

function trimTerminal(ops: readonly NearAccessKeyOp[]): readonly NearAccessKeyOp[] {
  const prepared = ops.filter(op => op.phase === 'prepared')
  const terminal = ops
    .filter(op => op.phase !== 'prepared')
    .sort((left, right) => right.createdAt - left.createdAt)
  const kept: NearAccessKeyOp[] = []
  const perScope = new Map<string, number>()
  for (const op of terminal) {
    if (kept.length >= MAX_TERMINAL) break
    const scope = `${op.network}\u0000${op.walletId}\u0000${op.accountId}`
    const count = perScope.get(scope) ?? 0
    if (count >= MAX_TERMINAL_PER_SCOPE) continue
    perScope.set(scope, count + 1)
    kept.push(op)
  }
  return Object.freeze([...prepared, ...kept])
}

async function readOps(storage: NearAccessKeyStoragePort): Promise<readonly NearAccessKeyOp[]> {
  const stored = await storage.get([NEAR_ACCESS_KEY_OPS_STORAGE_KEY])
  const metadata = stored[NEAR_ACCESS_KEY_OPS_STORAGE_KEY]
  if (metadata === undefined) return Object.freeze([])
  return parseOps(metadata)
}

async function writeOps(
  storage: NearAccessKeyStoragePort,
  ops: readonly NearAccessKeyOp[]
): Promise<void> {
  await storage.set({
    [NEAR_ACCESS_KEY_OPS_STORAGE_KEY]: Object.freeze({
      version: VERSION,
      ops
    })
  })
}

function parseOps(value: unknown): readonly NearAccessKeyOp[] {
  if (!isPlain(value) || value.version !== VERSION || !Array.isArray(value.ops)) {
    return Object.freeze([])
  }
  const ops: NearAccessKeyOp[] = []
  for (const entry of value.ops) {
    if (ops.length >= 256) break
    const parsed = parseOp(entry)
    if (parsed) ops.push(parsed)
  }
  return Object.freeze(ops)
}

function parseOp(value: unknown): NearAccessKeyOp | null {
  if (!isPlain(value)) return null
  if (Object.keys(value).some(key => SECRET_FIELDS.has(key))) return null
  if (
    !isId(value.opId) ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    !isId(value.walletId) ||
    !isId(value.accountId) ||
    (value.chainId !== 'near:mainnet' && value.chainId !== 'near:testnet') ||
    !isId(value.keyDomainId) ||
    !isId(value.nearAccountId) ||
    !isId(value.publicKey) ||
    (value.scheme !== 'ed25519' && value.scheme !== 'ml-dsa-65') ||
    (value.action !== 'add' && value.action !== 'delete') ||
    typeof value.setPrimary !== 'boolean' ||
    !isOptionalAccount(value.rewriteNearAccountId) ||
    (value.rollback !== 'new-attached' &&
      value.rollback !== 'new-record' &&
      value.rollback !== 'keep-record' &&
      value.rollback !== 'none') ||
    !isOptionalId(value.attachmentId) ||
    !isId(value.signingPublicKey) ||
    !isIndex(value.signingAccountIndex) ||
    !isIndex(value.targetAccountIndex) ||
    !isTimestamp(value.createdAt) ||
    (value.phase !== 'prepared' &&
      value.phase !== 'confirmed' &&
      value.phase !== 'failed' &&
      value.phase !== 'cancelled')
  ) {
    return null
  }
  const failureCode = parseFailureCode(value.failureCode, value.phase)
  if (failureCode === 'invalid') return null
  return Object.freeze({
    opId: value.opId,
    network: value.network,
    walletId: value.walletId,
    accountId: value.accountId,
    chainId: value.chainId,
    keyDomainId: value.keyDomainId,
    nearAccountId: value.nearAccountId,
    publicKey: value.publicKey,
    scheme: value.scheme,
    action: value.action,
    setPrimary: value.setPrimary,
    rewriteNearAccountId: value.rewriteNearAccountId,
    rollback: value.rollback,
    attachmentId: value.attachmentId,
    signingPublicKey: value.signingPublicKey,
    signingAccountIndex: value.signingAccountIndex,
    targetAccountIndex: value.targetAccountIndex,
    createdAt: value.createdAt,
    phase: value.phase,
    ...(failureCode === undefined ? {} : { failureCode })
  })
}

function parseFailureCode(
  value: unknown,
  phase: NearAccessKeyOpPhase
): NearAccessKeyExecutionFailureCode | undefined | 'invalid' {
  if (value === undefined) return phase === 'failed' ? 'invalid' : undefined
  if (phase !== 'failed' || !isFailureCode(value)) return 'invalid'
  return value
}

function isFailureCode(value: unknown): value is NearAccessKeyExecutionFailureCode {
  return (
    value === 'hash-only-public-key' ||
    value === 'invalid-public-key' ||
    value === 'account-not-found' ||
    value === 'access-key-not-found' ||
    value === 'signing-key-not-full-access' ||
    value === 'insufficient-balance' ||
    value === 'nonce-exhausted' ||
    value === 'signing-failed' ||
    value === 'broadcast-failed' ||
    value === 'execution-failed' ||
    value === 'confirmation-timeout' ||
    value === 'key-not-confirmed' ||
    value === 'self-check-failed' ||
    value === 'cancelled' ||
    value === 'rpc-failed'
  )
}

function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 4_096 && value.trim() === value
  )
}

function isOptionalId(value: unknown): value is string | null {
  return value === null || isId(value)
}

function isOptionalAccount(value: unknown): value is string | null {
  return value === null || isId(value)
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
