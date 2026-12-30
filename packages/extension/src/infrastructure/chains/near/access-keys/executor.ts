import { SerialTaskQueue } from '@/lib/async-utils'
import { logNearAccessKeyFailure, nearAccessKeyErrorName } from '@/lib/near-access-key-log'
import { parseNearAccountId, parseNearAnyPublicKey } from '@/core/chains/near'
import { KeyringError } from '@/core/keyring/protocol/errors'
import {
  NearAccessKeyActionError,
  buildNearAddFullAccessKeyAction,
  buildNearDeleteKeyAction,
  parseNearAccessKeyChainId,
  readNearChainPublicKey,
  type NearAccessKeyChainId,
  type NearAddFullAccessKeyAction,
  type NearChainPublicKey,
  type NearDeleteKeyAction
} from '@/core/chains/near/access-keys'

import type {
  NearAccessKeyFeeConfig,
  NearAccessKeyListSnapshot,
  NearAccessKeySnapshot,
  NearAccountSnapshot,
  NearTransactionStatus
} from '../near-rpc-types'
import { NearRpcError } from '../near-rpc-types'
import { quoteNearAccessKeyFee, type NearAccessKeyFeeRpc } from './fee'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n
const MAXIMUM_ACCOUNT_INDEX = 2_147_483_647
const CONFIRMATION_TIMEOUT_MS = 90_000
const POLL_INTERVAL_MS = 3_000
const SELF_CHECK_MESSAGE = 'Confirm this NEAR full access key'
const SELF_CHECK_RECIPIENT = 'noir-wallet'

export const NEAR_ACCESS_KEY_EXECUTION_FAILURE_CODES = Object.freeze([
  'hash-only-public-key',
  'invalid-public-key',
  'account-not-found',
  'access-key-not-found',
  'signing-key-not-full-access',
  'insufficient-balance',
  'nonce-exhausted',
  'signing-failed',
  'broadcast-failed',
  'execution-failed',
  'confirmation-timeout',
  'key-not-confirmed',
  'self-check-failed',
  'cancelled',
  'rpc-failed'
] as const)

export type NearAccessKeyExecutionFailureCode =
  (typeof NEAR_ACCESS_KEY_EXECUTION_FAILURE_CODES)[number]

export type NearAccessKeyExecutionResult =
  | { readonly status: 'confirmed'; readonly transactionHash: string }
  | { readonly status: 'failed'; readonly code: NearAccessKeyExecutionFailureCode }

export type NearAccessKeyScheme = 'ed25519' | 'ml-dsa-65'

export interface NearAccessKeyTransaction {
  readonly chainId: NearAccessKeyChainId
  readonly accountIndex: number
  readonly signerId: string
  readonly receiverId: string
  readonly nonce: string
  readonly blockHash: string
  readonly actions: readonly (NearAddFullAccessKeyAction | NearDeleteKeyAction)[]
}

export interface NearAccessKeySelfCheckRequest {
  readonly chainId: NearAccessKeyChainId
  readonly accountIndex: number
  readonly accountId: string
  readonly message: string
  readonly recipient: string
  readonly nonce: readonly number[]
  readonly callbackUrl: null
  readonly state: null
}

export interface NearAccessKeySigner {
  signTransaction(input: {
    readonly keyDomainId: string
    readonly scheme: NearAccessKeyScheme
    readonly signingPublicKey: string
    readonly accountIndex: number
    readonly transaction: NearAccessKeyTransaction
  }): Promise<{ readonly transactionBase64: string; readonly transactionHash: string }>
  signMessage(input: {
    readonly keyDomainId: string
    readonly scheme: NearAccessKeyScheme
    readonly signingPublicKey: string
    readonly accountIndex: number
    readonly request: NearAccessKeySelfCheckRequest
  }): Promise<{ readonly signatureBase64: string; readonly publicKey: string }>
}

export interface NearAccessKeyMessageVerifier {
  verifyNearMessage(request: {
    readonly chainId: NearAccessKeyChainId
    readonly accountId: string
    readonly publicKey: string
    readonly message: string
    readonly recipient: string
    readonly nonce: readonly number[]
    readonly callbackUrl: null
    readonly signature: string
  }): Promise<{ readonly signatureValid: boolean }>
}

export interface NearAccessKeyRpc extends NearAccessKeyFeeRpc {
  getAccessKey(
    accountId: string,
    publicKey: string,
    signal?: AbortSignal
  ): Promise<NearAccessKeySnapshot | null>
  listAccessKeys(accountId: string, signal?: AbortSignal): Promise<NearAccessKeyListSnapshot>
  broadcastSignedTransaction(transactionBase64: string, signal?: AbortSignal): Promise<string>
  getTransactionStatus(
    transactionHash: string,
    signerId: string,
    signal?: AbortSignal
  ): Promise<NearTransactionStatus>
}

type NearAccessKeyExecutionInputBase = {
  readonly chainId: NearAccessKeyChainId
  readonly nearAccountId: string
  readonly keyDomainId: string
  readonly signing: {
    readonly accountIndex: number
    readonly publicKey: string
  }
}

export type NearAccessKeyExecutionInput = NearAccessKeyExecutionInputBase &
  (
    | {
        readonly operation: 'add'
        readonly target: {
          readonly publicKey: string
          readonly accountIndex: number
        }
      }
    | {
        readonly operation: 'delete'
        readonly targetPublicKey: string
      }
  )

interface PreparedExecution {
  readonly chainId: NearAccessKeyChainId
  readonly nearAccountId: string
  readonly keyDomainId: string
  readonly signing: {
    readonly accountIndex: number
    readonly publicKey: string
    readonly scheme: NearAccessKeyScheme
  }
  readonly operation: 'add' | 'delete'
  readonly targetPublicKey: string
  readonly targetAccountIndex: number
  readonly action: NearAddFullAccessKeyAction | NearDeleteKeyAction
}

export interface NearAccessKeyExecutorOptions {
  readonly rpc: NearAccessKeyRpc
  readonly signer: NearAccessKeySigner
  readonly verifier: NearAccessKeyMessageVerifier
  readonly now?: () => number
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly randomNonce?: () => Uint8Array
}

export class NearAccessKeyExecutor {
  private readonly queues = new Map<string, SerialTaskQueue>()
  private readonly rpc: NearAccessKeyRpc
  private readonly signer: NearAccessKeySigner
  private readonly verifier: NearAccessKeyMessageVerifier
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly randomNonce: () => Uint8Array

  constructor(options: NearAccessKeyExecutorOptions) {
    this.rpc = options.rpc
    this.signer = options.signer
    this.verifier = options.verifier
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? delay
    this.randomNonce = options.randomNonce ?? randomNonceBytes
  }

  execute(
    input: NearAccessKeyExecutionInput,
    signal?: AbortSignal
  ): Promise<NearAccessKeyExecutionResult> {
    const prepared = prepareExecution(input)
    if ('code' in prepared) return Promise.resolve(failed(prepared.code))
    const queueKey = `${prepared.chainId}\0${prepared.nearAccountId}`
    const queue = this.queues.get(queueKey) ?? new SerialTaskQueue()
    this.queues.set(queueKey, queue)
    return queue.run(() => this.perform(prepared, signal))
  }

  private async perform(
    input: PreparedExecution,
    signal?: AbortSignal
  ): Promise<NearAccessKeyExecutionResult> {
    if (signal?.aborted) return failed('cancelled')
    try {
      const [account, accessKey, gasPriceRaw, config] = await Promise.all([
        this.rpc.getAccount(input.nearAccountId, signal),
        this.rpc.getAccessKey(input.nearAccountId, input.signing.publicKey, signal),
        this.rpc.getGasPrice(signal),
        this.rpc.getAccessKeyFeeConfig(signal)
      ])
      const ready = readiness(account, accessKey, input, gasPriceRaw, config)
      if (ready.status === 'failed') return ready
      const signed = await this.sign(input, ready.transaction, signal)
      if ('code' in signed) return failed(signed.code)
      const broadcast = await this.broadcast(
        signed.transactionBase64,
        signed.transactionHash,
        signal
      )
      if ('code' in broadcast) return failed(broadcast.code)
      const settled = await this.waitUntilFinal(
        broadcast.transactionHash,
        input.nearAccountId,
        signal
      )
      if (settled !== 'final') return failed(settlementCode(settled))
      const listed = await this.rpc.listAccessKeys(input.nearAccountId, signal)
      if (!listConfirms(listed, input)) return failed('key-not-confirmed')
      if (input.operation === 'delete') return confirmed(broadcast.transactionHash)
      const checked = await this.selfCheck(input, signal)
      if (checked !== 'ok') return failed(checked)
      return confirmed(broadcast.transactionHash)
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return failed('cancelled')
      if (error instanceof NearRpcError) {
        logNearAccessKeyFailure('execute', error.code)
        return failed(rpcCode(error))
      }
      if (error instanceof NearAccessKeyActionError) {
        logNearAccessKeyFailure('execute', error.code)
        return failed(error.code)
      }
      logNearAccessKeyFailure('execute', nearAccessKeyErrorName(error))
      return failed('rpc-failed')
    }
  }

  private async sign(
    input: PreparedExecution,
    transaction: NearAccessKeyTransaction,
    signal?: AbortSignal
  ): Promise<
    | { readonly transactionBase64: string; readonly transactionHash: string }
    | { readonly code: 'cancelled' | 'signing-failed' | 'rpc-failed' }
  > {
    if (signal?.aborted) return { code: 'cancelled' }
    try {
      return await this.signer.signTransaction({
        keyDomainId: input.keyDomainId,
        scheme: input.signing.scheme,
        signingPublicKey: input.signing.publicKey,
        accountIndex: input.signing.accountIndex,
        transaction
      })
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return { code: 'cancelled' }
      const code = signFailureCode(error)
      logCaughtFailure('sign', code, error)
      return { code }
    }
  }

  private async broadcast(
    transactionBase64: string,
    signedHash: string,
    signal?: AbortSignal
  ): Promise<
    { readonly transactionHash: string } | { readonly code: 'cancelled' | 'broadcast-failed' }
  > {
    try {
      const transactionHash = await this.rpc.broadcastSignedTransaction(transactionBase64, signal)
      if (transactionHash !== signedHash) return { code: 'broadcast-failed' }
      return { transactionHash }
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return { code: 'cancelled' }
      logCaughtFailure('broadcast', 'broadcast-failed', error)
      return { code: 'broadcast-failed' }
    }
  }

  private async waitUntilFinal(
    transactionHash: string,
    signerId: string,
    signal?: AbortSignal
  ): Promise<'final' | 'failed' | 'timeout' | 'cancelled' | 'rpc'> {
    const deadline = this.now() + CONFIRMATION_TIMEOUT_MS
    while (true) {
      if (signal?.aborted) return 'cancelled'
      let status: NearTransactionStatus
      try {
        status = await this.rpc.getTransactionStatus(transactionHash, signerId, signal)
      } catch (error) {
        if (signal?.aborted || isAbort(error)) return 'cancelled'
        if (error instanceof NearRpcError && error.code === 'cancelled') return 'cancelled'
        logCaughtFailure('wait', 'rpc', error)
        return 'rpc'
      }
      if (status.status === 'final') return 'final'
      if (status.status === 'failed') return 'failed'
      const remaining = deadline - this.now()
      if (remaining <= 0) return 'timeout'
      try {
        await this.sleep(Math.min(POLL_INTERVAL_MS, remaining), signal)
      } catch (error) {
        if (signal?.aborted || isAbort(error)) return 'cancelled'
        throw error
      }
    }
  }

  private async selfCheck(
    input: PreparedExecution,
    signal?: AbortSignal
  ): Promise<'ok' | 'self-check-failed' | 'cancelled'> {
    const nonceBytes = this.randomNonce()
    if (!(nonceBytes instanceof Uint8Array) || nonceBytes.byteLength !== 32) {
      return 'self-check-failed'
    }
    const nonce = Object.freeze(Array.from(nonceBytes))
    const target = readNearChainPublicKey(input.targetPublicKey)
    if (target.form !== 'ed25519' && target.form !== 'ml-dsa-65') return 'self-check-failed'
    const request = Object.freeze({
      chainId: input.chainId,
      accountIndex: input.targetAccountIndex,
      accountId: input.nearAccountId,
      message: SELF_CHECK_MESSAGE,
      recipient: SELF_CHECK_RECIPIENT,
      nonce,
      callbackUrl: null,
      state: null
    })
    let signed: { readonly signatureBase64: string; readonly publicKey: string }
    try {
      signed = await this.signer.signMessage({
        keyDomainId: input.keyDomainId,
        scheme: target.form,
        signingPublicKey: input.targetPublicKey,
        accountIndex: input.targetAccountIndex,
        request
      })
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return 'cancelled'
      logCaughtFailure('self-check', 'self-check-failed', error)
      return 'self-check-failed'
    }
    if (signed.publicKey !== input.targetPublicKey) return 'self-check-failed'
    try {
      const verified = await this.verifier.verifyNearMessage({
        chainId: input.chainId,
        accountId: input.nearAccountId,
        publicKey: input.targetPublicKey,
        message: request.message,
        recipient: request.recipient,
        nonce,
        callbackUrl: null,
        signature: signed.signatureBase64
      })
      return verified.signatureValid === true ? 'ok' : 'self-check-failed'
    } catch (error) {
      if (signal?.aborted || isAbort(error)) return 'cancelled'
      logCaughtFailure('self-check', 'self-check-failed', error)
      return 'self-check-failed'
    }
  }
}

function prepareExecution(
  input: NearAccessKeyExecutionInput
): PreparedExecution | { readonly code: NearAccessKeyExecutionFailureCode } {
  const chainId = parseNearAccessKeyChainId(input.chainId)
  const nearAccountId = parseNearAccountId(input.nearAccountId)
  const keyDomainId = readKeyDomainId(input.keyDomainId)
  const signingAccountIndex = readAccountIndex(input.signing.accountIndex)
  const targetPublicKey = input.operation === 'add' ? input.target.publicKey : input.targetPublicKey
  const targetAccountIndex =
    input.operation === 'add' ? readAccountIndex(input.target.accountIndex) : signingAccountIndex
  let action: NearAddFullAccessKeyAction | NearDeleteKeyAction
  try {
    action =
      input.operation === 'add'
        ? buildNearAddFullAccessKeyAction(targetPublicKey)
        : buildNearDeleteKeyAction(targetPublicKey)
  } catch (error) {
    if (error instanceof NearAccessKeyActionError) return { code: error.code }
    throw error
  }
  let scheme: NearAccessKeyScheme
  try {
    scheme = readSigningScheme(input.signing.publicKey)
  } catch (error) {
    if (error instanceof NearAccessKeyActionError) return { code: error.code }
    throw error
  }
  return {
    chainId,
    nearAccountId,
    keyDomainId,
    signing: {
      accountIndex: signingAccountIndex,
      publicKey: input.signing.publicKey,
      scheme
    },
    operation: input.operation,
    targetPublicKey: action.publicKey,
    targetAccountIndex,
    action
  }
}

function readiness(
  account: NearAccountSnapshot | null,
  accessKey: NearAccessKeySnapshot | null,
  input: PreparedExecution,
  gasPriceRaw: string,
  config: NearAccessKeyFeeConfig
):
  | { readonly status: 'ready'; readonly transaction: NearAccessKeyTransaction }
  | { readonly status: 'failed'; readonly code: NearAccessKeyExecutionFailureCode } {
  if (!account) return failed('account-not-found')
  if (!accessKey) return failed('access-key-not-found')
  if (accessKey.permission.kind !== 'full-access') return failed('signing-key-not-full-access')
  const quote = quoteNearAccessKeyFee({
    operation: input.operation,
    signingPublicKey: input.signing.publicKey,
    gasPriceRaw,
    config
  })
  if (!/^(?:0|[1-9][0-9]*)$/.test(account.amountRaw)) return failed('rpc-failed')
  if (BigInt(account.amountRaw) < quote.requiredYocto) return failed('insufficient-balance')
  if (!/^(?:0|[1-9][0-9]*)$/.test(accessKey.nonce)) return failed('rpc-failed')
  const nonce = BigInt(accessKey.nonce)
  if (nonce >= MAXIMUM_U64) return failed('nonce-exhausted')
  return {
    status: 'ready',
    transaction: Object.freeze({
      chainId: input.chainId,
      accountIndex: input.signing.accountIndex,
      signerId: input.nearAccountId,
      receiverId: input.nearAccountId,
      nonce: (nonce + 1n).toString(),
      blockHash: accessKey.blockHash,
      actions: Object.freeze([input.action])
    })
  }
}

function listConfirms(list: NearAccessKeyListSnapshot, input: PreparedExecution): boolean {
  const present = list.keys.some(
    key =>
      sameAccessKey(key.publicKey, input.targetPublicKey) && key.permission.kind === 'full-access'
  )
  if (input.operation === 'add') return present
  return !list.keys.some(key => sameAccessKey(key.publicKey, input.targetPublicKey))
}

function sameAccessKey(listedPublicKey: string, targetPublicKey: string): boolean {
  const listed = readNearChainPublicKey(listedPublicKey)
  const target = readNearChainPublicKey(targetPublicKey)
  if (target.form === 'ed25519' || target.form === 'secp256k1') {
    return listed.form === target.form && listed.publicKey === target.publicKey
  }
  if (target.form === 'ml-dsa-65') return mlDsaIdentity(listed) === target.publicKeyHash
  return listed.form === 'ml-dsa-65-hash' && listed.publicKey === target.publicKey
}

function mlDsaIdentity(key: NearChainPublicKey): string | null {
  if (key.form === 'ml-dsa-65') return key.publicKeyHash
  if (key.form === 'ml-dsa-65-hash') return key.publicKey
  return null
}

function readSigningScheme(publicKey: string): NearAccessKeyScheme {
  try {
    return parseNearAnyPublicKey(publicKey).scheme
  } catch {
    throw new NearAccessKeyActionError('invalid-public-key')
  }
}

function readAccountIndex(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAXIMUM_ACCOUNT_INDEX) {
    throw new Error('NEAR access key account index is invalid')
  }
  return value
}

function readKeyDomainId(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    value.trim() !== value
  ) {
    throw new Error('NEAR access key domain is invalid')
  }
  return value
}

function settlementCode(
  status: 'failed' | 'timeout' | 'cancelled' | 'rpc'
): NearAccessKeyExecutionFailureCode {
  if (status === 'failed') return 'execution-failed'
  if (status === 'timeout') return 'confirmation-timeout'
  if (status === 'cancelled') return 'cancelled'
  return 'rpc-failed'
}

function rpcCode(error: NearRpcError): NearAccessKeyExecutionFailureCode {
  if (error.code === 'account-not-found') return 'account-not-found'
  if (error.code === 'access-key-not-found') return 'access-key-not-found'
  if (error.code === 'cancelled') return 'cancelled'
  return 'rpc-failed'
}

function signFailureCode(error: unknown): 'rpc-failed' | 'signing-failed' {
  if (error instanceof NearRpcError && error.code !== 'cancelled') return 'rpc-failed'
  if (
    error instanceof KeyringError &&
    (error.retry === 'after-worker-restart' ||
      error.retry === 'status-check' ||
      error.retry === 'new-command')
  ) {
    return 'rpc-failed'
  }
  return 'signing-failed'
}

function logCaughtFailure(stage: string, code: string, error: unknown): void {
  const details = [nearAccessKeyErrorName(error)]
  if (error instanceof NearRpcError || error instanceof KeyringError) details.push(error.code)
  logNearAccessKeyFailure(stage, code, ...details)
}

function failed(code: NearAccessKeyExecutionFailureCode): {
  readonly status: 'failed'
  readonly code: NearAccessKeyExecutionFailureCode
} {
  return Object.freeze({ status: 'failed', code })
}

function confirmed(transactionHash: string): NearAccessKeyExecutionResult {
  return Object.freeze({ status: 'confirmed', transactionHash })
}

function randomNonceBytes(): Uint8Array {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytes
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
