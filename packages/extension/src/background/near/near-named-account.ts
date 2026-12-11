import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import {
  parseNearAccessKeyRecord,
  type NearAccessKeyChainId,
  type NearAccessKeyRecord,
  type NearAccessKeyScope,
  type NearAccessKeySigner
} from '@/core/chains/near/access-keys'
import { parseNearAccountId, parseNearBase58 } from '@/core/chains/near/identifiers'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  NearAccountCreateInvalidResponseError,
  NearAccountCreateResponseError,
  NearAccountCreationRequestError,
  assertNearAccountCreationTarget,
  type NearAccountCreateReceipt,
  type NearAccountCreationKind,
  type NearAccountCreationRejectionReason,
  type NearAccountCreationTarget,
  type SubmitNearAccountCreationInput
} from '@/infrastructure/chains/near/account-creation'
import {
  NearAccountCreationVaultError,
  type NearAccountCreationKeyMaterial
} from './near-account-creation-key'
import { createNearIdentityPin, type NearIdentityPinStore } from './near-identity-pin'
import { revertNamedMnemonicKeys } from '@/core/chains/near/mnemonic-create'

export const NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY = 'nearAccountCreationIntents.v1'
export const NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS = 3_000
export const NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS = 90_000

const MAX_INTENTS = 64

export type NearAccountCreationDiagnosticStage =
  | 'near-account-create:taken'
  | 'near-account-create:rejected'
  | 'near-account-create:unavailable'
  | 'near-account-create:timeout'
  | 'near-account-create:failed'

export type NearAccountAccessObservation = 'missing-account' | 'full-access' | 'present' | 'unknown'

export type NearAccountCreationResult =
  | { readonly status: 'available' }
  | { readonly status: 'taken' }
  | { readonly status: 'created'; readonly accountId: string }
  | { readonly status: 'confirming'; readonly nearAccountId: string }
  | { readonly status: 'pending'; readonly nearAccountId: string }
  | { readonly status: 'rejected' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'timeout' }
  | { readonly status: 'invalid'; readonly reason: NearAccountCreationRejectionReason }
  | { readonly status: 'unsupported' }
  | { readonly status: 'idle' }
  | { readonly status: 'abandoned' }

/** Applies a saved NEAR identity pin to the wallet catalog before the popup continues. */
export async function refreshPinnedNearIdentityAfterCreation(
  result: NearAccountCreationResult,
  refresh: () => Promise<void>
): Promise<NearAccountCreationResult> {
  if (result.status !== 'created') return result
  await refresh().catch(() => undefined)
  return result
}

export interface NearAccountScope {
  readonly walletId: string
  readonly accountId: string
}

export interface NearNamedAccountRequest extends NearAccountScope {
  readonly nearAccountId: string
}

export interface NearAccountCreationChain {
  viewAccessKey(accountId: string, publicKey: string): Promise<NearAccountAccessObservation>
  transactionStatus(
    transactionHash: string,
    signerId: string
  ): Promise<'unknown' | 'confirming' | 'failed' | 'final' | 'unavailable'>
}

export interface NearAccountCreationKeyWriter {
  save(record: unknown): Promise<void>
  setPrimary(
    walletId: string,
    accountId: string,
    chainId: 'near:mainnet',
    publicKey: string
  ): Promise<void>
  read(scope: NearAccessKeyScope): Promise<readonly NearAccessKeyRecord[]>
  deleteRecord(
    walletId: string,
    accountId: string,
    chainId: NearAccessKeyChainId,
    publicKey: string
  ): Promise<void>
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

export interface NearAccountCreationIntentStore {
  read(scope: NearAccountScope): Promise<NearAccountCreationIntent | null>
  write(intent: NearAccountCreationIntent): Promise<void>
  delete(scope: NearAccountScope): Promise<void>
  list(): Promise<readonly NearAccountCreationIntent[]>
}

export interface NearAccountCreationStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface NearAccountCreationDeps {
  readonly now: () => number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly network: () => Promise<string>
  readonly loadKey: (
    input: NearAccountScope & {
      readonly kind: NearAccountCreationKind
      readonly nearAccountId?: string
    }
  ) => Promise<NearAccountCreationKeyMaterial>
  readonly chain: NearAccountCreationChain
  readonly submit: (input: SubmitNearAccountCreationInput) => Promise<NearAccountCreateReceipt>
  readonly intents: NearAccountCreationIntentStore
  readonly keys: NearAccountCreationKeyWriter
  readonly pins: Pick<NearIdentityPinStore, 'write'>
  readonly notifyAccountsChanged: () => Promise<void>
  readonly recordDiagnostic: (stage: NearAccountCreationDiagnosticStage) => void
}

interface PreparedCreation {
  readonly target: NearAccountCreationTarget
  readonly material: NearAccountCreationKeyMaterial
  readonly keys: readonly NearAccountCreationIntentKey[]
}

interface RunningCreation {
  readonly kind: NearAccountCreationKind
  readonly promise: Promise<NearAccountCreationResult>
}

export interface NearAccountCreationController {
  check(request: NearNamedAccountRequest): Promise<NearAccountCreationResult>
  create(request: NearNamedAccountRequest): Promise<NearAccountCreationResult>
  status(scope: NearAccountScope): Promise<NearAccountCreationResult>
  abandon(scope: NearAccountScope): Promise<NearAccountCreationResult>
  startImplicit(scope: NearAccountScope): Promise<NearAccountCreationResult>
  resume(): Promise<void>
}

export function createNearAccountCreationController(
  deps: NearAccountCreationDeps
): NearAccountCreationController {
  const running = new Map<string, RunningCreation>()
  const aborts = new Map<string, AbortController>()

  return {
    check(request) {
      return runNamed(request, 'check')
    },
    create(request) {
      return track(request, 'named', () => runNamed(request, 'create'))
    },
    status,
    abandon,
    startImplicit(scope) {
      const current = running.get(scopeKey(scope))
      if (current?.kind === 'implicit') return current.promise
      if (current) return Promise.resolve({ status: 'unsupported' })
      return track(scope, 'implicit', () => runImplicit(scope))
    },
    async resume() {
      const intents = await deps.intents.list().catch(() => [])
      for (const intent of intents) {
        if (intent.phase === 'rejected') continue
        if (intent.kind === 'named' && intent.phase !== 'submitted') continue
        if (running.has(scopeKey(intent))) continue
        const quiet = intent.kind === 'implicit'
        void track(intent, intent.kind, () =>
          intent.phase === 'submitted' ? confirm(intent, quiet) : runImplicit(intent)
        ).catch(() => note(true, 'unavailable'))
      }
    }
  }

  function track(
    scope: NearAccountScope,
    kind: NearAccountCreationKind,
    operation: () => Promise<NearAccountCreationResult>
  ): Promise<NearAccountCreationResult> {
    const key = scopeKey(scope)
    const current = running.get(key)
    if (current?.kind === kind) return current.promise
    if (current) return Promise.resolve({ status: 'unsupported' })
    const promise = operation().finally(() => {
      if (running.get(key)?.promise === promise) running.delete(key)
    })
    running.set(key, { kind, promise })
    return promise
  }

  async function runNamed(
    request: NearNamedAccountRequest,
    mode: 'check' | 'create'
  ): Promise<NearAccountCreationResult> {
    if (request.nearAccountId.toLowerCase().startsWith('0x')) {
      return { status: 'invalid', reason: 'evm-address' }
    }
    if (!(await mainnet())) return { status: 'unsupported' }
    const prepared = await prepare('named', request, request.nearAccountId)
    if ('result' in prepared) return prepared.result
    if (mode === 'check') return inspectNamed(request, prepared)
    return pursue(request, prepared, false)
  }

  async function runImplicit(scope: NearAccountScope): Promise<NearAccountCreationResult> {
    if (!(await mainnet())) return settle(true, { status: 'unsupported' })
    const blocking = await readIntent(scope)
    if (blocking && blocking.kind === 'named' && blocking.phase !== 'rejected') {
      return { status: 'unsupported' }
    }
    const prepared = await prepare('implicit', scope)
    if ('result' in prepared) return settle(true, prepared.result)
    return pursue(scope, prepared, true)
  }

  async function prepare(
    kind: NearAccountCreationKind,
    scope: NearAccountScope,
    nearAccountId?: string
  ): Promise<{ readonly result: NearAccountCreationResult } | PreparedCreation> {
    let material: NearAccountCreationKeyMaterial
    try {
      material = await deps.loadKey({ ...scope, kind, nearAccountId })
    } catch (error) {
      if (error instanceof NearAccountCreationVaultError) {
        return {
          result: { status: error.status === 'unsupported' ? 'unsupported' : 'unavailable' }
        }
      }
      return { result: { status: 'unavailable' } }
    }
    if (kind === 'implicit' && material.accountIndex !== 0) {
      return { result: { status: 'unsupported' } }
    }
    const accountId = kind === 'implicit' ? material.implicitAddress : nearAccountId
    if (typeof accountId !== 'string') return { result: { status: 'unavailable' } }
    try {
      const target = assertNearAccountCreationTarget({
        kind,
        accountId,
        publicKeys: material.keys.map(key => key.publicKey),
        privateExecutionAddress: material.privateExecutionAddress
      })
      return { target, material, keys: alignCreationKeys(material, target) }
    } catch (error) {
      if (error instanceof NearAccountCreationVaultError) {
        return {
          result: { status: error.status === 'unsupported' ? 'unsupported' : 'unavailable' }
        }
      }
      if (error instanceof NearAccountCreationRequestError) {
        return { result: { status: 'invalid', reason: error.reason } }
      }
      return {
        result: {
          status: 'invalid',
          reason: kind === 'implicit' ? 'implicit-account' : 'named-account'
        }
      }
    }
  }

  async function inspectNamed(
    scope: NearAccountScope,
    prepared: PreparedCreation
  ): Promise<NearAccountCreationResult> {
    const observation = await observeKeys(prepared.target.accountId, prepared.target.publicKeys)
    if (observation === 'full-access') return commit(intentFrom(scope, prepared, 'unsent'), false)
    if (observation === 'present') return { status: 'taken' }
    if (observation === 'missing-account') return { status: 'available' }
    return { status: 'unavailable' }
  }

  async function pursue(
    scope: NearAccountScope,
    prepared: PreparedCreation,
    quiet: boolean
  ): Promise<NearAccountCreationResult> {
    const { target, material } = prepared
    const existing = await readIntent(scope)
    if (
      existing &&
      !sameTarget(existing, target) &&
      existing.phase === 'submitted' &&
      !expired(existing)
    ) {
      return settle(quiet, { status: 'unsupported' })
    }
    if (
      existing &&
      sameTarget(existing, target) &&
      existing.phase === 'submitted' &&
      !expired(existing)
    ) {
      return confirm(existing, quiet)
    }
    if (existing && sameTarget(existing, target) && existing.phase === 'rejected') {
      const observed = await observeKeys(target.accountId, target.publicKeys)
      if (observed === 'full-access') return commit(intentFrom(scope, prepared, 'unsent'), quiet)
      if (observed === 'present') {
        await deps.intents.delete(scope)
        return settle(quiet, { status: 'taken' })
      }
      if (observed !== 'missing-account') return settle(quiet, { status: 'unavailable' })
      return settle(quiet, { status: 'rejected' })
    }
    const observation = await observeKeys(target.accountId, target.publicKeys)
    if (observation === 'full-access') return commit(intentFrom(scope, prepared, 'unsent'), quiet)
    if (observation === 'present') {
      await deps.intents.delete(scope)
      return settle(quiet, { status: 'taken' })
    }
    if (observation !== 'missing-account') {
      if (quiet) await remember(intentFrom(scope, prepared, 'unsent'))
      return settle(quiet, { status: 'unavailable' })
    }
    const intent = intentFrom(scope, prepared, 'unsent')
    await remember(intent)
    return post(intent, material, quiet)
  }

  async function post(
    intent: NearAccountCreationIntent,
    material: NearAccountCreationKeyMaterial,
    quiet: boolean
  ): Promise<NearAccountCreationResult> {
    let receipt: NearAccountCreateReceipt
    try {
      receipt = await deps.submit({
        kind: intent.kind,
        accountId: intent.nearAccountId,
        publicKeys: intent.keys.map(key => key.publicKey),
        privateExecutionAddress: material.privateExecutionAddress
      })
    } catch (error) {
      if (
        error instanceof NearAccountCreateResponseError ||
        error instanceof NearAccountCreateInvalidResponseError
      ) {
        await remember({
          ...intent,
          phase: 'rejected',
          transactionHash: null,
          signerId: null,
          submittedAt: null
        })
        return settle(quiet, { status: 'rejected' })
      }
      return settle(quiet, { status: 'unavailable' })
    }
    const submitted: NearAccountCreationIntent = Object.freeze({
      ...intent,
      phase: 'submitted',
      transactionHash: receipt.transactionHash,
      signerId: receipt.signerId,
      submittedAt: deps.now()
    })
    await remember(submitted)
    return confirm(submitted, quiet)
  }

  async function confirm(
    intent: NearAccountCreationIntent,
    quiet: boolean
  ): Promise<NearAccountCreationResult> {
    if (
      intent.submittedAt === null ||
      intent.transactionHash === null ||
      intent.signerId === null
    ) {
      return settle(quiet, { status: 'unavailable' })
    }
    const transactionHash = intent.transactionHash
    const signerId = intent.signerId
    const deadline = intent.submittedAt + NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS
    const signal = signalFor(scopeKey(intent))
    while (deps.now() < deadline) {
      if (signal.aborted) return { status: 'abandoned' }
      const current = await readIntent(intent)
      if (!current || current.phase !== 'submitted') {
        // A status poll can commit this submission and remove the intent first.
        if ((await observeKeys(intent.nearAccountId, intent.keys)) === 'full-access') {
          return settle(quiet, { status: 'created', accountId: intent.nearAccountId })
        }
        return { status: 'abandoned' }
      }
      const observation = await observeKeys(current.nearAccountId, current.keys)
      if (observation === 'full-access') return commit(current, quiet)
      // The account can exist before this key is readable. Dropping the submitted
      // intent here makes the page treat a successful create as abandoned.
      if ((await transactionState(transactionHash, signerId)) === 'failed') {
        await deps.intents.delete(current)
        return settle(quiet, { status: 'unavailable' })
      }
      const remaining = deadline - deps.now()
      if (remaining <= 0) break
      await deps.sleep(Math.min(NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS, remaining), signal)
    }
    if (signal.aborted) return { status: 'abandoned' }
    await deps.intents.delete(intent)
    return settle(quiet, { status: 'timeout' })
  }

  async function commit(
    intent: NearAccountCreationIntent,
    quiet: boolean
  ): Promise<NearAccountCreationResult> {
    let primaryPublicKey: string | null = null
    for (const key of intent.keys) {
      const parsed = parseNearAnyPublicKey(key.publicKey)
      const record = parseNearAccessKeyRecord({
        walletId: intent.walletId,
        accountId: intent.accountId,
        chainId: 'near:mainnet',
        nearAccountId: intent.nearAccountId,
        scheme: parsed.scheme,
        publicKey: parsed.publicKey,
        ...(parsed.scheme === 'ml-dsa-65' ? { publicKeyHash: parsed.publicKeyHash } : {}),
        signer: key.signer,
        addedAt: deps.now()
      })
      await deps.keys.save(record)
      if (primaryPublicKey === null || parsed.scheme === 'ml-dsa-65') {
        primaryPublicKey = record.publicKey
      }
    }
    if (primaryPublicKey === null) return settle(quiet, { status: 'unavailable' })
    await deps.keys.setPrimary(intent.walletId, intent.accountId, 'near:mainnet', primaryPublicKey)
    await deps.pins.write(
      createNearIdentityPin({
        walletId: intent.walletId,
        accountId: intent.accountId,
        address: intent.nearAccountId,
        implicitAddress: intent.implicitAddress
      })
    )
    await deps.intents.delete(intent)
    await deps.notifyAccountsChanged().catch(() => {})
    return settle(quiet, { status: 'created', accountId: intent.nearAccountId })
  }

  async function status(scope: NearAccountScope): Promise<NearAccountCreationResult> {
    if (!(await mainnet())) return { status: 'unsupported' }
    const intent = await readIntent(scope)
    if (!intent || intent.kind !== 'named') return { status: 'idle' }
    if (intent.phase === 'rejected') return { status: 'rejected' }
    const observation = await observeKeys(intent.nearAccountId, intent.keys)
    if (observation === 'full-access') return commit(intent, false)
    if (observation === 'present' && intent.phase === 'submitted') {
      if (expired(intent)) {
        await deps.intents.delete(scope)
        return { status: 'timeout' }
      }
      return { status: 'confirming', nearAccountId: intent.nearAccountId }
    }
    if (observation === 'present') {
      await deps.intents.delete(scope)
      return { status: 'taken' }
    }
    if (intent.phase === 'submitted' && expired(intent)) {
      await deps.intents.delete(scope)
      return { status: 'timeout' }
    }
    if (intent.phase === 'submitted') {
      return { status: 'confirming', nearAccountId: intent.nearAccountId }
    }
    return { status: 'pending', nearAccountId: intent.nearAccountId }
  }

  async function abandon(scope: NearAccountScope): Promise<NearAccountCreationResult> {
    const intent = await readIntent(scope)
    const key = scopeKey(scope)
    const current = running.get(key)
    if (intent?.kind === 'implicit' || current?.kind === 'implicit') {
      return { status: 'unsupported' }
    }
    abortScope(key)
    if (current?.kind === 'named') await current.promise.catch(() => undefined)
    await deps.intents.delete(scope)
    if (!(await mainnet())) return { status: 'abandoned' }
    try {
      const records = await deps.keys.read({
        walletId: scope.walletId,
        accountId: scope.accountId,
        chainId: 'near:mainnet'
      })
      await revertNamedMnemonicKeys({
        records,
        implicitAddress: intent?.implicitAddress ?? null,
        deleteRecord: publicKey =>
          deps.keys.deleteRecord(scope.walletId, scope.accountId, 'near:mainnet', publicKey),
        setPrimary: publicKey =>
          deps.keys.setPrimary(scope.walletId, scope.accountId, 'near:mainnet', publicKey),
        pinImplicit: implicitAddress =>
          deps.pins.write(
            createNearIdentityPin({
              walletId: scope.walletId,
              accountId: scope.accountId,
              address: implicitAddress,
              implicitAddress
            })
          )
      })
    } catch {
      return { status: 'unavailable' }
    }
    return { status: 'abandoned' }
  }

  function intentFrom(
    scope: NearAccountScope,
    prepared: PreparedCreation,
    phase: 'unsent'
  ): NearAccountCreationIntent {
    return Object.freeze({
      version: 2,
      network: 'mainnet',
      walletId: scope.walletId,
      accountId: scope.accountId,
      kind: prepared.target.kind,
      nearAccountId: prepared.target.accountId,
      keys: prepared.keys,
      implicitAddress: prepared.material.implicitAddress,
      phase,
      transactionHash: null,
      signerId: null,
      startedAt: deps.now(),
      submittedAt: null
    })
  }

  async function mainnet(): Promise<boolean> {
    return (await deps.network()) === 'mainnet'
  }

  async function readIntent(scope: NearAccountScope): Promise<NearAccountCreationIntent | null> {
    return deps.intents.read(scope).catch(() => null)
  }

  async function remember(intent: NearAccountCreationIntent): Promise<void> {
    await deps.intents.write(intent)
  }

  async function observe(
    accountId: string,
    publicKey: string
  ): Promise<NearAccountAccessObservation> {
    try {
      return await deps.chain.viewAccessKey(accountId, publicKey)
    } catch {
      return 'unknown'
    }
  }

  async function observeKeys(
    accountId: string,
    keys: readonly { readonly publicKey: string }[]
  ): Promise<NearAccountAccessObservation> {
    const observations: NearAccountAccessObservation[] = []
    for (const key of keys) observations.push(await observe(accountId, key.publicKey))
    return combineObservations(observations)
  }

  async function transactionState(
    transactionHash: string,
    signerId: string
  ): Promise<'unknown' | 'confirming' | 'failed' | 'final' | 'unavailable'> {
    try {
      return await deps.chain.transactionStatus(transactionHash, signerId)
    } catch {
      return 'unavailable'
    }
  }

  function signalFor(key: string): AbortSignal {
    const current = aborts.get(key)
    if (current && !current.signal.aborted) return current.signal
    const controller = new AbortController()
    aborts.set(key, controller)
    return controller.signal
  }

  function abortScope(key: string): void {
    aborts.get(key)?.abort()
    aborts.delete(key)
  }

  function settle(quiet: boolean, result: NearAccountCreationResult): NearAccountCreationResult {
    note(quiet, result.status)
    return result
  }

  function note(quiet: boolean, status: NearAccountCreationResult['status']): void {
    if (!quiet) return
    if (
      status === 'created' ||
      status === 'abandoned' ||
      status === 'idle' ||
      status === 'pending' ||
      status === 'confirming' ||
      status === 'available'
    ) {
      return
    }
    const stage = diagnosticStage(status)
    if (!stage) return
    try {
      deps.recordDiagnostic(stage)
    } catch {
      // A diagnostic failure stays off the creation result.
    }
  }

  function expired(intent: NearAccountCreationIntent): boolean {
    return (
      intent.submittedAt !== null &&
      deps.now() >= intent.submittedAt + NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS
    )
  }
}

function sameTarget(intent: NearAccountCreationIntent, target: NearAccountCreationTarget): boolean {
  return (
    intent.kind === target.kind &&
    intent.nearAccountId === target.accountId &&
    intent.keys.length === target.publicKeys.length &&
    intent.keys.every((key, index) => key.publicKey === target.publicKeys[index]?.publicKey)
  )
}

function combineObservations(
  observations: readonly NearAccountAccessObservation[]
): NearAccountAccessObservation {
  if (observations.length === 0 || observations.some(item => item === 'unknown')) return 'unknown'
  if (observations.every(item => item === 'full-access')) return 'full-access'
  if (observations.every(item => item === 'missing-account')) return 'missing-account'
  // A missing account and an existing account cannot both be true.
  if (observations.some(item => item === 'missing-account')) return 'unknown'
  return 'present'
}

function alignCreationKeys(
  material: NearAccountCreationKeyMaterial,
  target: NearAccountCreationTarget
): readonly NearAccountCreationIntentKey[] {
  const keys = target.publicKeys.map(targetKey => {
    const match = material.keys.find(
      key => key.scheme === targetKey.scheme && key.publicKey === targetKey.publicKey
    )
    if (!match) throw new NearAccountCreationVaultError('unavailable')
    return Object.freeze({
      scheme: targetKey.scheme,
      publicKey: targetKey.publicKey,
      signer: copySigner(match.signer)
    })
  })
  return Object.freeze(keys)
}

function diagnosticStage(
  status: NearAccountCreationResult['status']
): NearAccountCreationDiagnosticStage | null {
  switch (status) {
    case 'taken':
      return 'near-account-create:taken'
    case 'rejected':
      return 'near-account-create:rejected'
    case 'unavailable':
      return 'near-account-create:unavailable'
    case 'timeout':
      return 'near-account-create:timeout'
    case 'invalid':
    case 'unsupported':
      return 'near-account-create:failed'
    default:
      return null
  }
}

function copySigner(signer: NearAccessKeySigner): NearAccessKeySigner {
  if (signer.kind === 'account') return Object.freeze({ kind: 'account' })
  if (signer.kind === 'wallet-seed') {
    return Object.freeze({ kind: 'wallet-seed', accountIndex: signer.accountIndex })
  }
  throw new NearAccountCreationVaultError('unsupported')
}

function scopeKey(scope: NearAccountScope): string {
  return `${scope.walletId}\n${scope.accountId}`
}

export function createNearAccountCreationIntentStore(
  storage: NearAccountCreationStorage,
  lock: <T>(operation: () => Promise<T>) => Promise<T> = withMetadataLock
): NearAccountCreationIntentStore {
  return {
    async read(scope) {
      const catalog = await readCatalog(storage)
      return catalog.find(intent => sameScope(intent, scope)) ?? null
    },
    async write(intent) {
      const parsed = parseIntent(intent)
      if (!parsed) throw new Error('NEAR account creation intent is invalid')
      await lock(async () => {
        const catalog = (await readCatalog(storage)).filter(item => !sameScope(item, parsed))
        catalog.push(parsed)
        if (catalog.length > MAX_INTENTS)
          throw new Error('NEAR account creation intent catalog is full')
        await storage.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
          version: 1,
          intents: catalog
        })
      })
    },
    async delete(scope) {
      await lock(async () => {
        const catalog = (await readCatalog(storage)).filter(item => !sameScope(item, scope))
        await storage.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
          version: 1,
          intents: catalog
        })
      })
    },
    async list() {
      return readCatalog(storage)
    }
  }
}

async function readCatalog(
  storage: NearAccountCreationStorage
): Promise<NearAccountCreationIntent[]> {
  const stored = await storage.get(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY)
  if (stored === undefined || stored === null) return []
  if (!isRecord(stored) || stored.version !== 1 || !Array.isArray(stored.intents)) return []
  if (stored.intents.length > MAX_INTENTS) return []
  return stored.intents.flatMap(item => {
    const parsed = parseIntent(item)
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

function parseIntent(value: unknown): NearAccountCreationIntent | null {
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
      signer: copySigner(parsed.signer)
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

function sameScope(intent: NearAccountScope, scope: NearAccountScope): boolean {
  return intent.walletId === scope.walletId && intent.accountId === scope.accountId
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
