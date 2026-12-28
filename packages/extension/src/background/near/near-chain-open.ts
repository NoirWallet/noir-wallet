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
import { parseNearAccountId, parseNearBase58 } from '@/core/chains/near/identifiers'

import {
  pollNearAccountCreation,
  readNearCreationObservation,
  type NearCreationAccessObservation
} from './near-account-creation-poll'
import {
  NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS,
  NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS,
  type NearAccountCreationChain
} from './near-named-account'

export const NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY = 'nearChainOpenReceipt.v1'

export type NearChainOpenKind = 'named' | 'implicit'

export type NearChainOpenKeys = {
  readonly kind: NearChainOpenKind
  readonly accountId: string
  readonly publicKeys: readonly string[]
  readonly implicitAddress: string
  readonly privateExecutionAddress: string | null
}

export type NearChainOpenOutcome =
  | { readonly status: 'created'; readonly accountId: string }
  | { readonly status: 'taken' | 'timeout' | 'invalid' | 'abandoned' }
  | { readonly status: 'rejected' | 'unavailable'; readonly message?: string }

export interface NearChainOpenReceipt {
  readonly accountId: string
  readonly publicKeys: readonly string[]
  readonly transactionHash: string
  readonly signerId: string
  readonly submittedAt: number
}

export interface NearChainOpenSession {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

export interface NearChainOpenDeps {
  readonly now: () => number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly chain: NearAccountCreationChain
  readonly submit: (input: SubmitNearAccountCreationInput) => Promise<NearAccountCreateReceipt>
  readonly session: NearChainOpenSession
}

export interface NearChainOpener {
  open(keys: NearChainOpenKeys, signal?: AbortSignal): Promise<NearChainOpenOutcome>
  abort(): void
}

interface ActiveOpen {
  readonly key: string
  readonly controller: AbortController
  readonly promise: Promise<NearChainOpenOutcome>
}

const RECEIPT_FIELDS = [
  'accountId',
  'publicKeys',
  'transactionHash',
  'signerId',
  'submittedAt'
] as const

export function createNearChainOpener(deps: NearChainOpenDeps): NearChainOpener {
  let active: ActiveOpen | null = null

  return {
    open(keys, signal) {
      let target: NearAccountCreationTarget
      try {
        target = assertNearAccountCreationTarget(keys)
      } catch (error) {
        if (error instanceof NearAccountCreationRequestError) {
          return Promise.resolve({ status: 'invalid' })
        }
        return Promise.resolve({ status: 'invalid' })
      }
      const key = flightKey(target)
      if (active && active.key === key && !active.controller.signal.aborted) {
        if (signal) listen(signal, active.controller)
        return active.promise
      }
      const controller = new AbortController()
      if (signal) listen(signal, controller)
      const previous = active
      const promise = run(deps, target, keys.privateExecutionAddress, controller.signal).finally(
        () => {
          if (active?.promise === promise) active = null
        }
      )
      active = { key, controller, promise }
      if (previous && previous.promise !== promise) previous.controller.abort()
      return promise
    },
    abort() {
      active?.controller.abort()
    }
  }
}

async function run(
  deps: NearChainOpenDeps,
  target: NearAccountCreationTarget,
  privateExecutionAddress: string | null,
  signal: AbortSignal
): Promise<NearChainOpenOutcome> {
  if (signal.aborted) return { status: 'abandoned' }
  const observation = await observe(deps, target, signal)
  if (signal.aborted) return { status: 'abandoned' }
  if (observation === 'full-access') {
    await clearReceipt(deps)
    return { status: 'created', accountId: target.accountId }
  }
  if (observation === 'present') {
    await clearReceipt(deps)
    return { status: 'taken' }
  }
  const receipt = await readReceipt(deps)
  const resumable = receipt !== null && sameSubmission(receipt, target) && !expired(deps, receipt)
  if (observation === 'unknown') {
    if (!resumable || receipt === null) return { status: 'unavailable' }
    return confirmReceipt(deps, target, receipt, signal)
  }
  if (observation !== 'missing-account') return { status: 'unavailable' }
  if (resumable && receipt !== null) return confirmReceipt(deps, target, receipt, signal)
  return post(deps, target, privateExecutionAddress, signal)
}

async function post(
  deps: NearChainOpenDeps,
  target: NearAccountCreationTarget,
  privateExecutionAddress: string | null,
  signal: AbortSignal
): Promise<NearChainOpenOutcome> {
  const publicKeys = target.publicKeys.map(key => key.publicKey)
  let posted: NearAccountCreateReceipt
  try {
    posted = await deps.submit({
      kind: target.kind,
      accountId: target.accountId,
      publicKeys,
      privateExecutionAddress
    })
  } catch (error) {
    if (signal.aborted) return { status: 'abandoned' }
    if (
      error instanceof NearAccountCreateResponseError ||
      error instanceof NearAccountCreateInvalidResponseError
    ) {
      return error instanceof NearAccountCreateResponseError && error.serverMessage
        ? { status: 'rejected', message: error.serverMessage }
        : { status: 'rejected' }
    }
    return error instanceof NearAccountCreateUnavailableError && error.serverMessage
      ? { status: 'unavailable', message: error.serverMessage }
      : { status: 'unavailable' }
  }
  const receipt: NearChainOpenReceipt = {
    accountId: target.accountId,
    publicKeys,
    transactionHash: posted.transactionHash,
    signerId: posted.signerId,
    submittedAt: deps.now()
  }
  await writeReceipt(deps, receipt)
  if (signal.aborted) return { status: 'abandoned' }
  return confirmReceipt(deps, target, receipt, signal)
}

async function confirmReceipt(
  deps: NearChainOpenDeps,
  target: NearAccountCreationTarget,
  receipt: NearChainOpenReceipt,
  signal: AbortSignal
): Promise<NearChainOpenOutcome> {
  const step = await pollNearAccountCreation({
    now: deps.now,
    sleep: deps.sleep,
    submittedAt: receipt.submittedAt,
    deadlineMs: NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS,
    intervalMs: NEAR_ACCOUNT_CREATION_POLL_INTERVAL_MS,
    signal,
    stillPending: async () => true,
    transactionStatus: current => transactionState(deps, receipt, current),
    observeAccess: current => observe(deps, target, current)
  })
  if (step.status === 'abandoned') return { status: 'abandoned' }
  if (step.status === 'full-access') {
    await clearReceipt(deps)
    return { status: 'created', accountId: target.accountId }
  }
  await clearReceipt(deps)
  return step.status === 'timeout' ? { status: 'timeout' } : { status: 'unavailable' }
}

async function observe(
  deps: NearChainOpenDeps,
  target: NearAccountCreationTarget,
  signal: AbortSignal
): Promise<NearCreationAccessObservation> {
  return readNearCreationObservation({
    accountId: target.accountId,
    publicKeys: target.publicKeys.map(key => key.publicKey),
    signal,
    viewAccount: deps.chain.viewAccount,
    async viewAccessKey(accountId, publicKey, current) {
      try {
        return await deps.chain.viewAccessKey(accountId, publicKey, current)
      } catch (error) {
        if (current?.aborted) throw error
        return 'unknown'
      }
    }
  })
}

async function transactionState(
  deps: NearChainOpenDeps,
  receipt: NearChainOpenReceipt,
  signal: AbortSignal
): Promise<'unknown' | 'confirming' | 'failed' | 'final' | 'unavailable'> {
  try {
    return await deps.chain.transactionStatus(receipt.transactionHash, receipt.signerId, signal)
  } catch (error) {
    if (signal.aborted) throw error
    return 'unavailable'
  }
}

function flightKey(target: NearAccountCreationTarget): string {
  return `${target.accountId}\n${target.publicKeys.map(key => key.publicKey).join('\n')}`
}

function sameSubmission(receipt: NearChainOpenReceipt, target: NearAccountCreationTarget): boolean {
  const publicKeys = target.publicKeys.map(key => key.publicKey)
  return (
    receipt.accountId === target.accountId &&
    receipt.publicKeys.length === publicKeys.length &&
    receipt.publicKeys.every((key, index) => key === publicKeys[index])
  )
}

function expired(deps: NearChainOpenDeps, receipt: NearChainOpenReceipt): boolean {
  return deps.now() >= receipt.submittedAt + NEAR_ACCOUNT_CREATION_CONFIRM_WINDOW_MS
}

async function readReceipt(deps: NearChainOpenDeps): Promise<NearChainOpenReceipt | null> {
  try {
    return parseReceipt(await deps.session.get(NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY))
  } catch {
    return null
  }
}

async function writeReceipt(deps: NearChainOpenDeps, receipt: NearChainOpenReceipt): Promise<void> {
  await deps.session.set(NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY, {
    accountId: receipt.accountId,
    publicKeys: [...receipt.publicKeys],
    transactionHash: receipt.transactionHash,
    signerId: receipt.signerId,
    submittedAt: receipt.submittedAt
  })
}

async function clearReceipt(deps: NearChainOpenDeps): Promise<void> {
  await deps.session.remove(NEAR_CHAIN_OPEN_RECEIPT_SESSION_KEY)
}

function parseReceipt(value: unknown): NearChainOpenReceipt | null {
  if (!isRecord(value) || !exactKeys(value, RECEIPT_FIELDS)) return null
  if (!Array.isArray(value.publicKeys) || value.publicKeys.length === 0) return null
  if (!value.publicKeys.every(key => typeof key === 'string' && key.length > 0)) return null
  if (!Number.isSafeInteger(value.submittedAt) || (value.submittedAt as number) < 0) return null
  const publicKeys = value.publicKeys.filter((key): key is string => typeof key === 'string')
  if (publicKeys.length !== value.publicKeys.length) return null
  try {
    return {
      accountId: parseNearAccountId(value.accountId, 'NEAR account ID'),
      publicKeys,
      transactionHash: parseNearBase58(value.transactionHash, 32, 'NEAR transaction hash'),
      signerId: parseNearAccountId(value.signerId, 'NEAR account ID'),
      submittedAt: value.submittedAt as number
    }
  } catch {
    return null
  }
}

function listen(signal: AbortSignal, controller: AbortController): void {
  if (signal.aborted) {
    controller.abort()
    return
  }
  signal.addEventListener('abort', () => controller.abort(), { once: true })
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
