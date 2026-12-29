import { rememberNearAccessKeyOrdinals } from '@/infrastructure/chains/near/access-keys/label-storage'
import {
  MAX_NEAR_ACCOUNT_CREATION_INTENTS,
  NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY,
  matchesNearAccountCreationScope,
  parseNearAccountCreationIntent,
  readNearAccountCreationIntents,
  type NearAccountCreationIntentReader
} from '@/infrastructure/persistence/near-account-creation-intent-reader'
import type {
  NearAccountCreationIntent,
  NearAccountCreationIntentKey,
  NearAccountCreationKind,
  NearAccountCreationResult,
  NearAccountScope,
  NearNamedAccountRequest
} from '@/core/chains/near/account-creation'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import {
  parseNearAccessKeyRecord,
  type NearAccessKeyChainId,
  type NearAccessKeyRecord,
  type NearAccessKeyScope,
  type NearAccessKeySigner
} from '@/core/chains/near/access-keys'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  NearAccountCreateInvalidResponseError,
  NearAccountCreateResponseError,
  NearAccountCreateUnavailableError,
  NearAccountCreationRequestError,
  assertNearAccountCreationTarget,
  type NearAccountCreateReceipt,
  type NearAccountCreationTarget,
  type SubmitNearAccountCreationInput
} from '@/infrastructure/chains/near/account-creation'
import {
  NearAccountCreationVaultError,
  type NearAccountCreationKeyMaterial
} from './near-account-creation-key'
import { createNearIdentityPin, type NearIdentityPinStore } from './near-identity-pin'
import { orderNearAccessKeyPublicKeys } from '@/core/chains/near/access-keys/labels'
import {
  pollNearAccountCreation,
  readNearCreationObservation
} from '@/services/chains/near/near-account-creation-poll'

export const NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS = 3_000
export const NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS = 90_000

export type NearAccountCreationDiagnosticStage =
  | 'near-account-create:taken'
  | 'near-account-create:rejected'
  | 'near-account-create:unavailable'
  | 'near-account-create:timeout'
  | 'near-account-create:failed'

export type NearAccountAccessObservation = 'missing-account' | 'full-access' | 'present' | 'unknown'

export type NearAccountPresence = Extract<
  NearAccountAccessObservation,
  'missing-account' | 'present' | 'unknown'
>

/** Applies a saved NEAR identity pin to the wallet catalog before the popup continues. */
export async function refreshPinnedNearIdentityAfterCreation(
  result: NearAccountCreationResult,
  refresh: () => Promise<void>
): Promise<NearAccountCreationResult> {
  if (result.status !== 'created') return result
  await refresh().catch(() => undefined)
  return result
}

export interface NearAccountCreationChain {
  viewAccount?(accountId: string, signal?: AbortSignal): Promise<NearAccountPresence>
  viewAccessKey(
    accountId: string,
    publicKey: string,
    signal?: AbortSignal
  ): Promise<NearAccountAccessObservation>
  transactionStatus(
    transactionHash: string,
    signerId: string,
    signal?: AbortSignal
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

export interface NearAccountCreationIntentStore {
  read(scope: NearAccountScope): Promise<NearAccountCreationIntent | null>
  write(intent: NearAccountCreationIntent): Promise<void>
  delete(scope: NearAccountScope): Promise<void>
  list(): Promise<readonly NearAccountCreationIntent[]>
}

export interface NearAccountCreationStorage extends NearAccountCreationIntentReader {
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
  const confirmed = new Map<string, { readonly status: 'created'; readonly accountId: string }>()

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
    confirmed.delete(scopeKey(request))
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
      // A rejected named create stays rejected. Implicit creation is the same
      // missing account, so the next attempt posts again.
      if (existing.kind !== 'implicit') return settle(quiet, { status: 'rejected' })
      await deps.intents.delete(scope)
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
        confirmed.delete(scopeKey(intent))
        return settle(
          quiet,
          creationFailure(
            'rejected',
            error instanceof NearAccountCreateResponseError ? error.serverMessage : null
          )
        )
      }
      return settle(
        quiet,
        creationFailure(
          'unavailable',
          error instanceof NearAccountCreateUnavailableError ? error.serverMessage : null
        )
      )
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
    const signal = signalFor(scopeKey(intent))
    const step = await pollNearAccountCreation({
      now: deps.now,
      sleep: deps.sleep,
      submittedAt: intent.submittedAt,
      deadlineMs: NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS,
      intervalMs: NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS,
      signal,
      async stillPending() {
        const current = await readIntent(intent)
        return current !== null && current.phase === 'submitted'
      },
      transactionStatus: current => transactionState(transactionHash, signerId, current),
      observeAccess: current => observeKeys(intent.nearAccountId, intent.keys, current)
    })
    if (step.status === 'abandoned') return { status: 'abandoned' }
    if (step.status === 'transaction-failed') {
      await deps.intents.delete(intent)
      return settle(quiet, { status: 'unavailable' })
    }
    if (step.status === 'timeout') {
      await deps.intents.delete(intent)
      return settle(quiet, { status: 'timeout' })
    }
    const result = await commit(intent, quiet)
    if (result.status === 'created' && intent.kind === 'named') {
      confirmed.set(
        scopeKey(intent),
        Object.freeze({ status: 'created', accountId: result.accountId })
      )
    }
    return result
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
    await rememberNearAccessKeyOrdinals(
      { network: 'mainnet', walletId: intent.walletId, accountId: intent.accountId },
      orderNearAccessKeyPublicKeys(
        intent.keys.map(key => ({
          publicKey: key.publicKey,
          primary: key.publicKey === primaryPublicKey,
          addedAt: null,
          onDevice: true,
          createdBlock: null,
          ordinal: null
        }))
      )
    ).catch(() => undefined)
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
    if (intent?.kind === 'named') {
      if (intent.phase === 'rejected') return { status: 'rejected' }
      if (intent.phase === 'submitted') {
        if (expired(intent)) {
          await deps.intents.delete(scope)
          return { status: 'timeout' }
        }
        return { status: 'confirming', nearAccountId: intent.nearAccountId }
      }
      return { status: 'pending', nearAccountId: intent.nearAccountId }
    }
    return confirmed.get(scopeKey(scope)) ?? { status: 'idle' }
  }

  async function abandon(scope: NearAccountScope): Promise<NearAccountCreationResult> {
    confirmed.delete(scopeKey(scope))
    const intent = await readIntent(scope)
    const key = scopeKey(scope)
    const current = running.get(key)
    if (intent?.kind === 'implicit' || current?.kind === 'implicit') {
      return { status: 'unsupported' }
    }
    abortScope(key)
    if (current?.kind === 'named') await current.promise.catch(() => undefined)
    await deps.intents.delete(scope)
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
    publicKey: string,
    signal?: AbortSignal
  ): Promise<NearAccountAccessObservation> {
    try {
      return await deps.chain.viewAccessKey(accountId, publicKey, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      return 'unknown'
    }
  }

  function observeKeys(
    accountId: string,
    keys: readonly { readonly publicKey: string }[],
    signal?: AbortSignal
  ): Promise<NearAccountAccessObservation> {
    return readNearCreationObservation({
      accountId,
      publicKeys: keys.map(key => key.publicKey),
      signal,
      viewAccount: deps.chain.viewAccount,
      viewAccessKey: (id, publicKey, current) => observe(id, publicKey, current)
    })
  }

  async function transactionState(
    transactionHash: string,
    signerId: string,
    signal?: AbortSignal
  ): Promise<'unknown' | 'confirming' | 'failed' | 'final' | 'unavailable'> {
    try {
      return await deps.chain.transactionStatus(transactionHash, signerId, signal)
    } catch (error) {
      if (signal?.aborted) throw error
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

function creationFailure(
  status: 'rejected' | 'unavailable',
  message: string | null
): NearAccountCreationResult {
  return message ? { status, message } : { status }
}

function sameTarget(intent: NearAccountCreationIntent, target: NearAccountCreationTarget): boolean {
  return (
    intent.kind === target.kind &&
    intent.nearAccountId === target.accountId &&
    intent.keys.length === target.publicKeys.length &&
    intent.keys.every((key, index) => key.publicKey === target.publicKeys[index]?.publicKey)
  )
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
      const catalog = await readNearAccountCreationIntents(storage)
      return catalog.find(intent => matchesNearAccountCreationScope(intent, scope)) ?? null
    },
    async write(intent) {
      const parsed = parseNearAccountCreationIntent(intent)
      if (!parsed) throw new Error('NEAR account creation intent is invalid')
      await lock(async () => {
        const catalog = (await readNearAccountCreationIntents(storage)).filter(
          item => !matchesNearAccountCreationScope(item, parsed)
        )
        catalog.push(parsed)
        if (catalog.length > MAX_NEAR_ACCOUNT_CREATION_INTENTS)
          throw new Error('NEAR account creation intent catalog is full')
        await storage.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
          version: 1,
          intents: catalog
        })
      })
    },
    async delete(scope) {
      await lock(async () => {
        const catalog = (await readNearAccountCreationIntents(storage)).filter(
          item => !matchesNearAccountCreationScope(item, scope)
        )
        await storage.set(NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY, {
          version: 1,
          intents: catalog
        })
      })
    },
    async list() {
      return readNearAccountCreationIntents(storage)
    }
  }
}
