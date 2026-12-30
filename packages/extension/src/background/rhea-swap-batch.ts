import { waitForDelayOrAbort } from '@/lib/async-utils'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { parseAccountId } from '@/core/accounts/domain'
import {
  buildNearConfidentialFungibleDepositActions,
  buildNearDirectWrapExchange,
  buildNearIntentsDepositActions,
  guardNearDirectUnwrap,
  nearConfidentialDepositContractId,
  nearFungibleAssetId,
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_MAINNET_WRAPPED_ASSET_ID,
  nearAccountStorageReserveYocto,
  nearPublicKeyFromImplicitAccountId,
  parseNearAccountId,
  parseNearBase58,
  supportsNearPrivateExecution,
  WRAP_NEAR_CONTRACT_ID,
  type NearIntentsDepositAction,
  type NearWrapExchangePlan
} from '@/core/chains/near'
import { parseAssetId } from '@/core/chains/registry'
import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseSigningCommandId, type SigningCommandId } from '@/core/keyring/ports'
import type {
  RheaSwapNearTransactionBatchPlan,
  RheaSwapNearTransactionBatchReview
} from '@/core/services/rhea-swap'
import type { RheaSwapService } from './rhea-swap-service'
import {
  capRheaSwapAttachedGas,
  isNearWrapSwapSource,
  nearDirectNativeHoldYocto,
  nearSwapNativeRequiredYocto,
  nearSwapPrepaidGasYocto,
  prepareRheaSwapNativeNearBatch,
  spendRheaSwapWrappedNear,
  type NearWrapTransaction
} from '@/core/services/rhea-swap/rhea-swap-near-wrap'
import { skipRegisteredNearSwapStorage } from '@/core/services/rhea-swap/near-swap-skip-registered-storage'
import { NEAR_INCOGNITO_UNFUNDED_ERROR } from '@/core/services/rhea-swap/rhea-swap-near-private-route'
import { getNearSwapTransactionLabel } from '@/core/services/rhea-swap/near-swap-transaction-label'
import { acceptNearDirectDeposit } from '@/core/chains/near/near-incognito-move'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes,
  nearMlDsaExtraExecutionGas
} from '@/infrastructure/chains/near/near-network-fee'
import type {
  NearNativeTransferCostConfig,
  NearTransactionStatus
} from '@/infrastructure/chains/near/near-rpc-types'
import {
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionSegmentId,
  type RheaSwapTransactionBinding,
  type TransactionAccountScope,
  type TransactionFailureCode,
  type TransactionGraph,
  type TransactionSegmentId
} from '@/core/transactions/domain'
import {
  classifyNearExecutionOutcome,
  createConfiguredNearRpcClient,
  formatNearBalanceShortage,
  NearRpcError,
  type NearReadRpc
} from '@/infrastructure/chains/near'
import {
  canActivateNearAccount,
  resolveNearTransactionSender
} from '@/infrastructure/chains/near/near-inactive-sender'
import { assertNearNamedAccountSigningKey } from '@/infrastructure/chains/near/near-named-account-signing-key'
import type { NearCommitBroadcastRpc } from '@/infrastructure/chains/near/near-rpc-types'
import type { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { TransactionRepository } from '@/ports/repositories'
import { createNearSigner } from './native-signing'
import { allowsInactiveNearReview } from './native-transfer-controller'
import {
  encodeNearDAppFunctionArgs,
  parseNearDAppTransactionBatch,
  type NearTransactionRequest
} from './near-dapp-codecs'
import { loadActiveNearTransferContext, type ActiveNearTransferContext } from './near-transfer'
import { NEAR_TRANSACTION_MONITOR_ALARM } from './native-transaction-monitor'
import { RHEA_SWAP_TRANSACTION_MONITOR_ALARM } from './rhea-swap-transaction-monitor'
import {
  ChromeSessionRheaSwapPendingStore,
  parseRheaReview,
  type StoredSwapReview,
  readRheaSwapStoredString as readString,
  type RheaSwapPendingStore
} from './rhea-swap-pending-store'
import {
  applyRheaSwapNativeBroadcast,
  applyRheaSwapNativeFailure,
  completeRheaSwapExecution,
  persistRheaSwapNativeGraph,
  createSwapExecution,
  createRheaSwapExecution,
  rheaNearOriginSegmentId
} from './rhea-swap-execution'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n
const MAXIMUM_SIGNED_TRANSACTION_BYTES = 256 * 1024
const RETRYABLE_NEAR_BROADCAST_CODES = new Set([
  'timeout',
  'network-unavailable',
  'rate-limited',
  'cancelled'
])
const NEAR_NATIVE_HOLD_TOKENS = new Set([
  'native',
  'near',
  'wrap.near',
  'nep141:wrap.near',
  'near:mainnet/nep141:wrap.near'
])

function isNearNativeHoldToken(tokenIn: string): boolean {
  return NEAR_NATIVE_HOLD_TOKENS.has(tokenIn)
}

function nearDirectExpectedFeeYocto(
  transactions: readonly NearWrapTransaction[],
  gasPriceRaw: string,
  costs: NearNativeTransferCostConfig,
  extraExecutionGas = 0n
): string {
  if (!/^(?:0|[1-9][0-9]*)$/.test(gasPriceRaw)) {
    throw new Error('RHEA Swap NEAR gas price is unavailable')
  }
  const gasPriceYocto = BigInt(gasPriceRaw)
  let total = 0n
  for (const transaction of transactions) {
    if (transaction.actions.length === 0) continue
    total += nearExpectedNetworkFeeFromConfig({
      gasPriceYocto,
      costs,
      extraExecutionGas,
      selfReceiver:
        transaction.signerId !== undefined && transaction.signerId === transaction.receiverId,
      actions: transaction.actions.map(action => {
        if (action.type === 'transfer') return { kind: 'transfer' as const }
        if (!/^(?:0|[1-9][0-9]*)$/.test(action.gas)) {
          throw new Error('RHEA Swap NEAR action gas is invalid')
        }
        return {
          kind: 'function-call' as const,
          methodName: action.methodName,
          argsByteLength: nearFunctionCallArgBytes(action.methodName, action.args),
          attachedGas: BigInt(action.gas)
        }
      })
    })
  }
  return total.toString()
}

class NearSwapCommitError extends Error {
  readonly failureCode: Extract<TransactionFailureCode, 'invalid' | 'reverted'>

  constructor(
    message: string,
    failureCode: Extract<TransactionFailureCode, 'invalid' | 'reverted'>
  ) {
    super(message)
    this.name = 'NearSwapCommitError'
    this.failureCode = failureCode
  }
}

function isRetryableNearBroadcastError(error: unknown): boolean {
  if (error instanceof NearRpcError) return RETRYABLE_NEAR_BROADCAST_CODES.has(error.code)
  return !(error instanceof NearSwapCommitError)
}

const NEAR_BROADCAST_STATUS_ATTEMPTS = 4
const NEAR_BROADCAST_STATUS_DELAY_MS = 250

type NearBroadcastObservation = 'accepted' | 'failed' | 'pending'
type NearCommittedStatus = 'confirming' | 'final'

function committedNearStatusFromResult(
  result: Readonly<Record<string, unknown>>
): NearCommittedStatus {
  return result.final_execution_status === 'FINAL' ? 'final' : 'confirming'
}

function committedNearStatusFromObservation(
  status: NearTransactionStatus['status']
): NearCommittedStatus | null {
  if (status === 'final') return 'final'
  if (status === 'executed' || status === 'confirming') return 'confirming'
  return null
}

async function observeNearBroadcast(
  readStatus: () => Promise<NearTransactionStatus | null>,
  delay: (ms: number) => Promise<void>,
  attempts: number
): Promise<NearBroadcastObservation> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await delay(NEAR_BROADCAST_STATUS_DELAY_MS)
    const status = (await readStatus().catch(() => null))?.status
    if (status === 'final' || status === 'executed' || status === 'confirming') return 'accepted'
    if (status === 'failed') return 'failed'
  }
  return 'pending'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedNearFailure(value: unknown): string {
  let text = 'unreadable'
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = 'unreadable'
  }
  const compact = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()
  return compact.length > 240 ? `${compact.slice(0, 240)}…` : compact
}

function assertNearCommitSucceeded(
  result: Readonly<Record<string, unknown>>,
  sourceHash: string
): void {
  const transaction = result.transaction
  const hash = isRecord(transaction) && typeof transaction.hash === 'string' ? transaction.hash : ''
  if (hash !== sourceHash) {
    throw new NearSwapCommitError(
      'RHEA Swap NEAR committed transaction hash does not match',
      'invalid'
    )
  }
  const outcome = classifyNearExecutionOutcome(result)
  if (outcome === 'success') return
  if (outcome === 'failure') {
    const status = result.status
    throw new NearSwapCommitError(
      isRecord(status) && 'Failure' in status
        ? `RHEA Swap NEAR transaction failed: ${boundedNearFailure(status.Failure)}`
        : 'RHEA Swap NEAR transaction failed on chain',
      'reverted'
    )
  }
  throw new NearSwapCommitError('RHEA Swap NEAR transaction did not execute', 'invalid')
}

type PendingNearCommand = Readonly<{
  commandId: SigningCommandId
  payloadFingerprint: string
}>

type PendingNearSignedTransaction = Readonly<{
  transaction: string
  sourceHash: string
}>

type PendingBatch = Readonly<{
  sender: string
  commands: readonly PendingNearCommand[]
  signedTransactions: readonly PendingNearSignedTransaction[]
}>

type PendingNearExecution = StoredSwapReview &
  PendingBatch &
  Readonly<{
    sourceLabels?: readonly string[]
    planFingerprint?: string
    nativeDepositsYocto?: string
    /** Set only when the sender did not exist at review. The batch cannot be signed. */
    inactiveSenderFeeYocto?: string
  }>

type DirectInput = Readonly<{
  sender: string
  kind: 'direct-wrap' | 'direct-unwrap'
  amountYocto: string
}>
type DirectResult = Readonly<{ exchangeId: string; sourceHash: string; transactionId: string }>
type PendingNearWrapExchange = PendingBatch &
  DirectInput &
  Readonly<{
    schemaVersion: 1
    quoteHandle: string
    chainId: string
    scope: TransactionAccountScope
    payloadFingerprint: string
    actionFingerprint: string
    expiresAt: number
  }>

type Pending = PendingNearExecution | PendingNearWrapExchange

function parseExchangeId(value: unknown) {
  const id = readString(value, 'NEAR wrap exchange', 160)
  if (!/^near-wrap:[0-9A-Za-z:_-]{1,120}$/.test(id))
    throw new Error('NEAR wrap exchange is invalid')
  return id
}
function isDirectWrapKind(value: unknown): value is PendingNearWrapExchange['kind'] {
  return value === 'direct-wrap' || value === 'direct-unwrap'
}

function parseDirectAmount(value: unknown): string {
  const amount = readString(value, 'NEAR wrap amount', 40)
  if (!/^[1-9][0-9]*$/.test(amount)) throw new Error('NEAR wrap amount is invalid')
  return amount
}

function parseCanonicalBase64(value: unknown, label: string): string {
  const parsed = readString(value, label, Math.ceil((MAXIMUM_SIGNED_TRANSACTION_BYTES * 4) / 3) + 4)
  if (
    parsed.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed)
  ) {
    throw new Error(`${label} must be canonical base64`)
  }
  let binary: string
  try {
    binary = atob(parsed)
  } catch {
    throw new Error(`${label} must be canonical base64`)
  }
  if (
    binary.length === 0 ||
    binary.length > MAXIMUM_SIGNED_TRANSACTION_BYTES ||
    btoa(binary) !== parsed
  ) {
    throw new Error(`${label} must be canonical base64`)
  }
  return parsed
}

function parseFingerprint(candidate: unknown, label: string) {
  const fingerprint = readString(candidate, label, 64)
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error(label + ' is invalid')
  return fingerprint
}
function parseBatch(record: Record<string, unknown>): PendingBatch {
  if (
    !Array.isArray(record.commands) ||
    !record.commands.length ||
    record.commands.length > 16 ||
    !Array.isArray(record.signedTransactions) ||
    record.signedTransactions.length > record.commands.length
  )
    throw new Error('Stored NEAR batch is invalid')
  const commands = record.commands.map((value, index): PendingNearCommand => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Stored RHEA Swap NEAR command ${index} is invalid`)
    }
    const command = value as Record<string, unknown>
    if (
      Object.keys(command).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(command, 'commandId') ||
      !Object.prototype.hasOwnProperty.call(command, 'payloadFingerprint')
    ) {
      throw new Error(`Stored RHEA Swap NEAR command ${index} is invalid`)
    }
    return Object.freeze({
      commandId: parseSigningCommandId(
        readString(command.commandId, `Stored RHEA Swap NEAR command ${index}`, 128)
      ),
      payloadFingerprint: parseFingerprint(
        command.payloadFingerprint,
        `Stored RHEA Swap NEAR command fingerprint ${index}`
      )
    })
  })
  const signedTransactions = record.signedTransactions.map(
    (value, index): PendingNearSignedTransaction => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Stored RHEA Swap NEAR signed transaction ${index} is invalid`)
      }
      const signed = value as Record<string, unknown>
      if (
        Object.keys(signed).length !== 2 ||
        !Object.prototype.hasOwnProperty.call(signed, 'transaction') ||
        !Object.prototype.hasOwnProperty.call(signed, 'sourceHash')
      ) {
        throw new Error(`Stored RHEA Swap NEAR signed transaction ${index} is invalid`)
      }
      return Object.freeze({
        transaction: parseCanonicalBase64(
          signed.transaction,
          `Stored RHEA Swap NEAR transaction ${index}`
        ),
        sourceHash: parseNearBase58(
          signed.sourceHash,
          32,
          `Stored RHEA Swap NEAR transaction hash ${index}`
        )
      })
    }
  )

  return {
    sender: parseNearAccountId(record.sender, 'Stored NEAR sender'),
    commands: Object.freeze(commands),
    signedTransactions: Object.freeze(signedTransactions)
  }
}

function parsePending(value: unknown): PendingNearExecution {
  const { record, review } = parseRheaReview(
    value,
    ['commands', 'signedTransactions'],
    ['planFingerprint', 'sourceLabels', 'nativeDepositsYocto', 'inactiveSenderFeeYocto']
  )
  const batch = parseBatch(record)
  if (
    !review.chainId.startsWith('near:') ||
    review.binding.sender !== batch.sender ||
    (record.sourceLabels !== undefined &&
      (!Array.isArray(record.sourceLabels) || record.sourceLabels.length !== batch.commands.length))
  )
    throw new Error('Stored RHEA Swap NEAR fields are invalid')
  const planFingerprint =
    record.planFingerprint === undefined
      ? undefined
      : parseFingerprint(record.planFingerprint, 'Stored RHEA Swap NEAR plan fingerprint')
  const readYocto = (value: unknown, label: string) => {
    if (value === undefined) return undefined
    const amount = readString(value, label, 40)
    if (!/^(?:0|[1-9][0-9]*)$/.test(amount)) throw new Error(`${label} is invalid`)
    return amount
  }
  const nativeDepositsYocto = readYocto(
    record.nativeDepositsYocto,
    'Stored RHEA Swap NEAR deposits'
  )
  const inactiveSenderFeeYocto = readYocto(
    record.inactiveSenderFeeYocto,
    'Stored RHEA Swap NEAR fee'
  )
  return Object.freeze({
    ...review,
    ...batch,
    ...(Array.isArray(record.sourceLabels)
      ? {
          sourceLabels: Object.freeze(
            record.sourceLabels.map((label, index) =>
              readString(label, `Stored RHEA Swap NEAR source label ${index}`, 80)
            )
          )
        }
      : {}),
    ...(planFingerprint === undefined ? {} : { planFingerprint }),
    ...(nativeDepositsYocto === undefined ? {} : { nativeDepositsYocto }),
    ...(inactiveSenderFeeYocto === undefined ? {} : { inactiveSenderFeeYocto })
  })
}
async function fingerprintBatch(fingerprints: readonly string[]): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify(fingerprints))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface BatchOptions {
  readonly service: Pick<
    RheaSwapService,
    | 'readNearTransactionBatchPlan'
    | 'readPreparedBuild'
    | 'readQuoteSecurityContext'
    | 'recordTransactionSubmission'
    | 'reportSubmission'
    | 'discard'
  >
  readonly signer: Pick<NearMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'> &
    Partial<Pick<NearMultichainSigningClient, 'refreshExpiry'>>
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccessKey'
    | 'getAccount'
    | 'getFinalBlock'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
    | 'getTransactionStatus'
    | 'getFungibleTokenBalance'
    | 'isFungibleTokenAccountRegistered'
    | 'isTransferRecipientRegistered'
    | 'viewFunction'
  > &
    Pick<NearCommitBroadcastRpc, 'broadcastSignedTransactionAndWait'>
  readonly pending: RheaSwapPendingStore<PendingNearExecution>
  readonly directPending: RheaSwapPendingStore<PendingNearWrapExchange>
  readonly refreshChainBalances?: (request: {
    readonly scope: TransactionAccountScope
    readonly chainIds: readonly string[]
  }) => Promise<void> | void
  readonly repository: Pick<TransactionRepository, 'create' | 'get' | 'applySegmentEvent'>
  readonly loadContext: () => Promise<ActiveNearTransferContext | null>
  readonly deriveNearPea?: (
    keyDomainId: ActiveNearTransferContext['chainAccount']['scope']['keyDomainId'],
    accountIndex: number
  ) => Promise<Readonly<{ readonly address: string }>>
  readonly scheduleMonitoring: () => Promise<void>
  readonly delay?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly createId?: () => string
}

function wrapExchangeTransactions(
  sender: string,
  plan: NearWrapExchangePlan
): readonly NearWrapTransaction[] {
  return Object.freeze([
    Object.freeze({
      signerId: sender,
      receiverId: plan.receiverId,
      actions: Object.freeze(
        plan.actions.map(action =>
          Object.freeze({
            type: 'functionCall' as const,
            methodName: action.methodName,
            args: action.args,
            gas: action.gas,
            deposit: action.depositYocto
          })
        )
      )
    })
  ])
}

function parseDirectPending(value: unknown): PendingNearWrapExchange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Stored NEAR wrap exchange is invalid')
  }
  const record = value as Record<string, unknown>
  const required = [
    'schemaVersion',
    'quoteHandle',
    'kind',
    'amountYocto',
    'chainId',
    'sender',
    'scope',
    'commands',
    'signedTransactions',
    'payloadFingerprint',
    'actionFingerprint',
    'expiresAt'
  ]
  if (
    record.schemaVersion !== 1 ||
    Object.keys(record).length !== required.length ||
    required.some(key => !Object.prototype.hasOwnProperty.call(record, key)) ||
    !isDirectWrapKind(record.kind) ||
    !record.scope ||
    typeof record.scope !== 'object' ||
    Array.isArray(record.scope) ||
    !Number.isSafeInteger(record.expiresAt) ||
    (record.expiresAt as number) <= 0
  ) {
    throw new Error('Stored NEAR wrap exchange fields are invalid')
  }
  const scope = record.scope as Record<string, unknown>
  if (
    Object.keys(scope).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(scope, 'keyDomainId') ||
    !Object.prototype.hasOwnProperty.call(scope, 'accountId')
  ) {
    throw new Error('Stored NEAR wrap exchange scope is invalid')
  }
  const chainId = readString(record.chainId, 'Stored NEAR wrap exchange chain', 64)
  if (!chainId.startsWith('near:')) throw new Error('Stored NEAR wrap exchange chain is invalid')
  return Object.freeze({
    schemaVersion: 1,
    quoteHandle: parseExchangeId(record.quoteHandle),
    kind: record.kind,
    amountYocto: parseDirectAmount(record.amountYocto),
    chainId,
    ...parseBatch(record),
    scope: Object.freeze({
      keyDomainId: parseKeyDomainId(scope.keyDomainId),
      accountId: parseAccountId(scope.accountId)
    }),
    payloadFingerprint: parseFingerprint(
      record.payloadFingerprint,
      'NEAR wrap exchange fingerprint'
    ),
    actionFingerprint: parseFingerprint(record.actionFingerprint, 'NEAR wrap exchange actions'),
    expiresAt: record.expiresAt as number
  })
}

function nearWrapTransactionId(exchangeId: string) {
  return parseTransactionId(`tx:near-wrap:${exchangeId.slice('near-wrap:'.length)}`)
}

function nearWrapOriginId(exchangeId: string, index: number): TransactionSegmentId {
  return parseTransactionSegmentId(
    `segment:near-wrap:origin:${index}:${exchangeId.slice('near-wrap:'.length)}`
  )
}

function nearWrapExchangeGraph(
  pending: PendingNearWrapExchange,
  exchangeId: string,
  now: number
): TransactionGraph {
  const transactionId = nearWrapTransactionId(exchangeId)
  const nativeAssetId = parseAssetId(`${pending.chainId}/slip44:397`).id
  const wrappedAssetId = parseAssetId(nearFungibleAssetId(pending.chainId, 'wrap.near')).id
  const wrap = pending.kind === 'direct-wrap'
  const party = Object.freeze({ chainId: pending.chainId, address: pending.sender })
  const segmentIds = pending.signedTransactions.map((_, index) =>
    nearWrapOriginId(exchangeId, index)
  )
  return parseTransactionGraph({
    root: {
      id: transactionId,
      scope: pending.scope,
      kind: 'swap',
      status: 'signed',
      segmentIds,
      createdAt: now,
      updatedAt: now,
      revision: 0,
      intent: {
        schemaVersion: 1,
        direction: 'outgoing',
        primaryAmount: {
          assetId: wrap ? nativeAssetId : wrappedAssetId,
          amountRaw: pending.amountYocto
        },
        counterAmount: {
          assetId: wrap ? wrappedAssetId : nativeAssetId,
          amountRaw: pending.amountYocto
        },
        sender: party,
        recipient: party
      }
    },
    segments: pending.signedTransactions.map((signed, index) => ({
      id: segmentIds[index],
      transactionId,
      role: 'origin',
      target: { kind: 'onchain', chainId: pending.chainId },
      status: 'signed',
      requiredForFinality: true,
      dependsOn: [],
      evidence: { transactionHash: signed.sourceHash, requiredConfirmations: 1 },
      createdAt: now,
      updatedAt: now,
      revision: 0
    }))
  })
}

function nearWrapOriginsMatch(graph: TransactionGraph, pending: PendingNearWrapExchange): boolean {
  const origins = graph.segments.filter(segment => segment.role === 'origin')
  return (
    origins.length === pending.signedTransactions.length &&
    origins.every(
      (origin, index) =>
        origin.evidence?.transactionHash === pending.signedTransactions[index]?.sourceHash
    )
  )
}

export function createBatchExecution(options: BatchOptions) {
  const { now = Date.now, createId = () => crypto.randomUUID(), repository, rpc } = options
  const lifecycle = {
    now,
    joinConfirmation: true,
    hasProgress: (pending: Pending) => pending.signedTransactions.length > 0,
    remaining: (pending: Pending) => pending.commands.length - pending.signedTransactions.length,
    async validate(pending: Pending) {
      const { context, sender } = await resolveSigningIdentity(pending.sender)
      const scope = context.chainAccount.scope
      if (
        sender !== pending.sender ||
        scope.chainId !== pending.chainId ||
        scope.keyDomainId !== pending.scope.keyDomainId ||
        scope.accountId !== pending.scope.accountId
      ) {
        throw new Error('The active Account changed before NEAR signing')
      }
      if (context.chainAccount.identity.kind === 'account-identifier') {
        await assertNearNamedAccountSigningKey({
          rpc,
          accountId: context.chainAccount.identity.value,
          publicKey: context.publicKey
        })
      }
    },
    async cancelCommands(pending: Pending) {
      await cancelPreparedCommands(
        pending.scope,
        pending.commands.slice(pending.signedTransactions.length)
      )
    }
  }

  async function verifyCommands(pending: Pending) {
    const fingerprints = pending.commands.map(command => command.payloadFingerprint)
    if ((await fingerprintBatch(fingerprints)) !== pending.payloadFingerprint)
      throw new Error('NEAR signing commands changed after review')
  }

  async function signNext(pending: Pending, signal: AbortSignal) {
    const index = pending.signedTransactions.length
    const command = pending.commands[index]
    const deadlineAt = 'binding' in pending ? pending.binding.expiresAt : undefined
    const refreshed = options.signer.refreshExpiry?.(
      pending.scope.keyDomainId,
      command.commandId,
      deadlineAt
    )
    if (typeof refreshed === 'number' && refreshed > pending.expiresAt) {
      pending = { ...pending, expiresAt: deadlineAt === undefined ? refreshed : pending.expiresAt }
      if ('binding' in pending) await options.pending.put(pending)
      else await options.directPending.put(pending)
    }
    const signed = await options.signer.confirm(
      pending.scope.keyDomainId,
      command.commandId,
      signal
    )
    if (
      signed.kind !== 'signed-payload' ||
      signed.payload.encoding !== 'base64' ||
      !signed.transactionId
    ) {
      throw new Error(`NEAR signer returned an invalid transaction at index ${index}`)
    }
    return {
      ...pending,
      signedTransactions: [
        ...pending.signedTransactions,
        { transaction: signed.payload.value, sourceHash: signed.transactionId }
      ]
    }
  }

  const quoted = createRheaSwapExecution<PendingNearExecution, RheaSwapNearTransactionBatchReview>({
    ...lifecycle,
    pending: options.pending,
    service: options.service,
    build: buildQuoted,
    async beforeSign(pending, stationPaysGas) {
      if (pending.inactiveSenderFeeYocto !== undefined) {
        throw new Error('NEAR account is not active. Fund it with Gas Station and review again.')
      }
      await verifyCommands(pending)
      const { quoteHandle, sender, binding, planFingerprint } = pending
      const plan = await options.service.readNearTransactionBatchPlan(quoteHandle)
      assertBinding(plan, binding, sender, pending.chainId)
      if (
        planFingerprint !== undefined &&
        (await fingerprintBatch([JSON.stringify(plan.transactions)])) !== planFingerprint &&
        (await fingerprintBatch([
          JSON.stringify({
            tokenIn: plan.tokenIn,
            amountIn: plan.amountIn,
            transactions: plan.transactions
          })
        ])) !== planFingerprint
      ) {
        throw new Error('RHEA Swap NEAR batch changed after review')
      }
      if (binding.origin.assetId !== NEAR_MAINNET_NATIVE_ASSET_ID) return
      try {
        const directDeposit = await publicPrivateMoveDeposit(quoteHandle, sender, binding, plan)
        const requests = await skipRegisteredNearSwapStorage(
          directDeposit ??
            (await nativeNearWrapBatch(plan, sender, parsePlanTransactions(plan), true)),
          sender,
          options.rpc
        )
        await assertNativeNearBalance(sender, requests, stationPaysGas)
      } catch (error) {
        if (!lifecycle.hasProgress(pending)) {
          await lifecycle.cancelCommands(pending)
          await options.pending.delete(quoteHandle)
        }
        throw error
      }
    },
    sign: async (pending, _validate, signal) => parsePending(await signNext(pending, signal)),
    async submit(pending, recovering, validate) {
      const { graph, waiting } = await submitBatch(pending, recovering, validate)
      const sourceHash =
        waiting ?? pending.signedTransactions[pending.signedTransactions.length - 1].sourceHash
      const submission = await options.service.recordTransactionSubmission(
        pending.quoteHandle,
        sourceHash
      )
      if (waiting) return Object.freeze({ submission, graph })
      return completeRheaSwapExecution(options, pending.quoteHandle, { submission, graph })
    }
  })
  const direct = createSwapExecution<
    PendingNearWrapExchange,
    RheaSwapNearTransactionBatchReview,
    DirectResult,
    DirectInput
  >({
    ...lifecycle,
    pending: options.directPending,
    build: buildExchange,
    async beforeSign(pending) {
      await verifyCommands(pending)
      const { plan } = await buildDirectExchange(
        pending.sender,
        pending.kind,
        BigInt(pending.amountYocto)
      )
      if ((await fingerprintBatch([JSON.stringify(plan.actions)])) !== pending.actionFingerprint) {
        if (!lifecycle.hasProgress(pending)) {
          await lifecycle.cancelCommands(pending)
          await options.directPending.delete(pending.quoteHandle)
        }
        throw new Error('NEAR wrap exchange changed. Review again.')
      }
    },
    sign: async (pending, _validate, signal) => parseDirectPending(await signNext(pending, signal)),
    async submit(pending, recovering, validate) {
      const { graph } = await submitBatch(pending, recovering, validate)
      const exchangeId = pending.quoteHandle
      const sourceHash =
        pending.signedTransactions[pending.signedTransactions.length - 1].sourceHash
      await options.scheduleMonitoring()
      await options.directPending.delete(exchangeId)
      return Object.freeze({ exchangeId, sourceHash, transactionId: graph.root.id })
    }
  })

  async function persistExchange(pending: PendingNearWrapExchange) {
    const exchangeId = pending.quoteHandle
    const existing = await repository.get(pending.scope, nearWrapTransactionId(exchangeId))
    if (existing) {
      if (!nearWrapOriginsMatch(existing, pending))
        throw new Error('NEAR wrap exchange conflicts with an existing transaction')
      return existing
    }
    const created = await writeLocalActivity(
      'create',
      repository,
      nearWrapExchangeGraph(pending, exchangeId, now())
    )
    if (created.status === 'id-conflict')
      throw new Error('NEAR wrap exchange conflicts with an existing transaction')
    return created.graph
  }

  async function commitTransaction(
    signed: PendingNearSignedTransaction,
    sender: string,
    recovering: boolean,
    validate: () => Promise<void>
  ) {
    const { sourceHash, transaction } = signed
    const readStatus = async () => (await rpc.getTransactionStatus(sourceHash, sender)).status
    if (recovering) {
      const status = await readStatus()
      if (status === 'failed')
        throw new NearSwapCommitError('RHEA Swap NEAR transaction failed on chain', 'reverted')
      if (status !== 'unknown') return committedNearStatusFromObservation(status) ?? false
    }
    await validate()
    try {
      const result = await rpc.broadcastSignedTransactionAndWait(transaction)
      assertNearCommitSucceeded(result, sourceHash)
      return committedNearStatusFromResult(result)
    } catch (error) {
      if (error instanceof NearSwapCommitError) throw error
      const retryable = isRetryableNearBroadcastError(error)
      const observation = await observeNearBroadcast(
        () => rpc.getTransactionStatus(sourceHash, sender),
        options.delay ?? (ms => waitForDelayOrAbort(ms)),
        retryable ? NEAR_BROADCAST_STATUS_ATTEMPTS : 1
      )
      if (observation === 'accepted') {
        const observed = await rpc.getTransactionStatus(sourceHash, sender).catch(() => null)
        return committedNearStatusFromObservation(observed?.status ?? 'executed') ?? 'confirming'
      }
      if (observation === 'failed')
        throw new NearSwapCommitError('RHEA Swap NEAR transaction failed on chain', 'reverted')
      if (retryable) return false
      throw new NearSwapCommitError(
        error instanceof Error && error.message
          ? error.message
          : 'RHEA Swap NEAR transaction was rejected',
        'invalid'
      )
    }
  }

  async function submitBatch(pending: Pending, recovering: boolean, validate: () => Promise<void>) {
    const { signedTransactions, quoteHandle, sender } = pending
    const isQuote = 'binding' in pending
    const store = isQuote ? options.pending : options.directPending
    let graph = isQuote
      ? await persistRheaSwapNativeGraph(repository, pending, {
          chain: 'near',
          hashes: signedTransactions.map(item => item.sourceHash)
        })
      : await persistExchange(pending)
    let accepted = false
    try {
      for (const [index, signed] of signedTransactions.entries()) {
        const originId = isQuote
          ? rheaNearOriginSegmentId(pending.graphSuffix, index)
          : nearWrapOriginId(quoteHandle, index)
        const current = await repository.get(graph.root.scope, graph.root.id)
        const origin = current?.segments.find(segment => segment.id === originId)
        if (!current || !origin || origin.evidence?.transactionHash !== signed.sourceHash)
          throw new Error('NEAR graph has missing or conflicting broadcast evidence')
        graph = current
        if (origin.status === 'failed' || graph.root.status === 'failed') {
          await store.delete(quoteHandle)
          throw new NearSwapCommitError(
            'RHEA Swap NEAR transaction failed on chain',
            origin.failure?.code === 'reverted' ? 'reverted' : 'invalid'
          )
        }
        if (
          origin.status === 'broadcast' ||
          origin.status === 'confirming' ||
          origin.status === 'final'
        )
          continue
        if (origin.status !== 'signed')
          throw new Error('NEAR transaction is not ready for broadcast')
        const evidence = {
          repository,
          chain: 'near' as const,
          graph,
          originId,
          sourceHash: signed.sourceHash,
          createId,
          now
        }
        let committed: NearCommittedStatus | false
        try {
          committed = await commitTransaction(signed, sender, recovering, validate)
          if (!committed) {
            await options.scheduleMonitoring().catch(() => {})
            if (isQuote) return { graph, waiting: signed.sourceHash }
            throw new Error('NEAR wrap exchange is signed and waiting to broadcast')
          }
        } catch (error) {
          if (error instanceof NearSwapCommitError) {
            await applyRheaSwapNativeFailure({ ...evidence, failureCode: error.failureCode })
            await store.delete(quoteHandle)
          }
          throw error
        }
        accepted = true
        graph = await applyRheaSwapNativeBroadcast({ ...evidence, status: committed })
      }
      return { graph, waiting: undefined }
    } finally {
      if (!isQuote && accepted) {
        try {
          await options.refreshChainBalances?.({
            scope: pending.scope,
            chainIds: [pending.chainId]
          })
        } catch {}
      }
    }
  }

  function parsePlanTransactions(plan: RheaSwapNearTransactionBatchPlan) {
    return parseNearDAppTransactionBatch([
      {
        transactions: plan.transactions.map(transaction => ({
          ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
          receiverId: transaction.receiverId,
          actions: transaction.actions
        }))
      }
    ])
  }

  async function buildQuoted(
    quoteHandle: string,
    binding: RheaSwapTransactionBinding,
    mode: 'main' | 'private',
    prepareOptions?: Readonly<{ stationPaysGas?: boolean; allowInactiveSender?: boolean }>
  ) {
    const plan = await options.service.readNearTransactionBatchPlan(quoteHandle)
    const build = await options.service.readPreparedBuild(quoteHandle)
    if (
      build.request?.confidentiality === 'basic' &&
      build.fromChain === 'near' &&
      build.toChain === 'near'
    ) {
      const rawDeposit =
        build.raw.deposit && typeof build.raw.deposit === 'object'
          ? (build.raw.deposit as { memo?: unknown; depositMemo?: unknown })
          : undefined
      const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
      const executionAddress =
        'depositAddress' in build.execution ? build.execution.depositAddress : undefined
      const accepted = acceptNearDirectDeposit({
        depositAddress: build.deposit?.depositAddress ?? executionAddress,
        memo: text(rawDeposit?.memo) ?? text(build.raw.memo),
        depositMemo: text(rawDeposit?.depositMemo) ?? text(build.raw.depositMemo)
      })
      if (!accepted.ok) throw new Error(accepted.error)
    }
    const identity = await resolveSigningIdentity(binding.sender)
    if ((mode === 'private') !== (identity.kind === 'pea-near-transaction')) {
      throw new Error('RHEA Swap NEAR sender does not match its execution mode')
    }
    const { context, sender } = identity
    assertBinding(plan, binding, sender, context.chainAccount.scope.chainId)
    const originalRequests = parsePlanTransactions(plan)
    await options.rpc.assertExpectedChain()
    const directDeposit = await publicPrivateMoveDeposit(quoteHandle, sender, binding, plan)
    let requests = originalRequests
    const nativeSource = isNearWrapSwapSource(
      context.chainAccount.scope.chainId,
      binding.origin.assetId,
      binding.origin.protocolAssetId,
      plan.tokenIn
    )
    if (directDeposit) {
      requests = directDeposit
    } else if (nativeSource) {
      requests = await nativeNearWrapBatch(plan, sender, originalRequests, true)
    } else if (binding.origin.assetId === NEAR_MAINNET_WRAPPED_ASSET_ID) {
      const balance = await options.rpc.getFungibleTokenBalance('wrap.near', sender)
      if (
        balance.contractId !== 'wrap.near' ||
        balance.accountId !== sender ||
        !/^(?:0|[1-9][0-9]*)$/.test(balance.amountRaw)
      ) {
        throw new Error('RHEA Swap NEAR wrapped balance does not match the signer')
      }
      const spent = spendRheaSwapWrappedNear(originalRequests)
      if (BigInt(balance.amountRaw) < spent.amountRaw) {
        throw new Error('wNEAR balance is insufficient')
      }
      requests = spent.transactions
    }
    requests = await skipRegisteredNearSwapStorage(requests, sender, options.rpc)
    requests = capRheaSwapAttachedGas(requests)
    if (
      (directDeposit !== null || nativeSource) &&
      binding.origin.assetId === NEAR_MAINNET_NATIVE_ASSET_ID
    ) {
      await assertNativeNearBalance(sender, requests, prepareOptions?.stationPaysGas === true)
    }
    const signed = await prepareNearSigningBatch(
      identity,
      requests,
      prepareOptions?.stationPaysGas === true &&
        prepareOptions.allowInactiveSender === true &&
        allowsInactiveNearReview(context.chainAccount.scope.chainId, context.keyDomainSource)
    )
    const [existingAccount, costs] = await Promise.all([
      options.rpc.getAccount(sender),
      options.rpc.getNativeTransferCostConfig()
    ])
    const account = existingAccount ?? (signed.inactiveSender ? { storageUsage: 0 } : null)
    if (
      !account ||
      !Number.isSafeInteger(account.storageUsage) ||
      account.storageUsage < 0 ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.storageAmountPerByteRaw)
    ) {
      throw new Error('RHEA Swap NEAR account balance is unavailable')
    }
    const attachedDepositsYocto = requests.reduce(
      (total, transaction) =>
        total + transaction.actions.reduce((sum, action) => sum + BigInt(action.deposit), 0n),
      0n
    )
    const nativePrincipal =
      binding.origin.assetId === NEAR_MAINNET_NATIVE_ASSET_ID ? BigInt(plan.amountIn) : 0n
    const pending = parsePending({
      schemaVersion: 1,
      quoteHandle: plan.quoteHandle,
      executionId: plan.executionId,
      chainId: context.chainAccount.scope.chainId,
      sender,
      scope: {
        keyDomainId: context.chainAccount.scope.keyDomainId,
        accountId: context.chainAccount.scope.accountId
      },
      commands: signed.commands,
      sourceLabels: signed.prepared.map(command => {
        if (command.summary.schema !== 'near.transaction.v1') {
          throw new Error('RHEA Swap NEAR transaction summary is invalid')
        }
        return getNearSwapTransactionLabel(command.summary)
      }),
      signedTransactions: [],
      payloadFingerprint: signed.payloadFingerprint,
      expiresAt: binding.expiresAt,
      graphSuffix: createId(),
      graphCreatedAt: now(),
      binding,
      planFingerprint: await fingerprintBatch([JSON.stringify(plan.transactions)]),
      nativeDepositsYocto: attachedDepositsYocto.toString(),
      ...(signed.inactiveSender ? { inactiveSenderFeeYocto: signed.maximumFeeYocto } : {})
    })
    return {
      pending,
      review: Object.freeze({
        quoteHandle: plan.quoteHandle,
        executionId: plan.executionId,
        chainId: pending.chainId,
        sender,
        summaries: signed.summaries,
        payloadFingerprint: pending.payloadFingerprint,
        expiresAt: pending.expiresAt,
        networkFeeYocto: signed.networkFeeYocto,
        maximumFeeYocto: signed.maximumFeeYocto,
        storageReserveYocto: nearAccountStorageReserveYocto(
          BigInt(account.storageUsage),
          BigInt(costs.storageAmountPerByteRaw)
        ).toString(),
        attachedDepositsYocto: (attachedDepositsYocto > nativePrincipal
          ? attachedDepositsYocto - nativePrincipal
          : 0n
        ).toString()
      })
    }
  }

  async function prepareNearSigningBatch(
    identity: {
      readonly context: ActiveNearTransferContext
      readonly sender: string
      readonly publicKey: string
      readonly kind: 'near-transaction' | 'pea-near-transaction'
    },
    requests: readonly NearWrapTransaction[],
    allowInactiveSender = false
  ): Promise<{
    readonly inactiveSender: boolean
    readonly prepared: readonly Awaited<ReturnType<NearMultichainSigningClient['prepare']>>[]
    readonly commands: readonly PendingNearCommand[]
    readonly summaries: RheaSwapNearTransactionBatchReview['summaries']
    readonly payloadFingerprint: string
    readonly expiresAt: number
    readonly networkFeeYocto: string
    readonly maximumFeeYocto: string
  }> {
    const { context, sender } = identity
    if (
      identity.kind === 'pea-near-transaction' &&
      context.chainAccount.identity.kind === 'account-identifier'
    ) {
      await assertNearNamedAccountSigningKey({
        rpc: options.rpc,
        accountId: context.chainAccount.identity.value,
        publicKey: context.publicKey
      })
    }
    const [accessKey, gasPriceRaw, costs] = await Promise.all([
      options.rpc.getAccessKey(sender, identity.publicKey),
      options.rpc.getGasPrice(),
      options.rpc.getNativeTransferCostConfig()
    ])
    // Price the requests that will be signed. A quote plan can be rewritten before this point.
    const networkFeeYocto = nearDirectExpectedFeeYocto(
      requests,
      gasPriceRaw,
      costs,
      nearMlDsaExtraExecutionGas(identity.publicKey)
    )
    if (
      !/^(?:0|[1-9][0-9]*)$/.test(gasPriceRaw) ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.minGasPurchasePriceRaw)
    ) {
      throw new Error('RHEA Swap NEAR gas price is unavailable')
    }
    const spot = BigInt(gasPriceRaw)
    const minimum = BigInt(costs.minGasPurchasePriceRaw)
    const maximumFeeYocto = nearSwapPrepaidGasYocto(
      requests,
      spot > minimum ? spot : minimum,
      sender,
      costs,
      nearMlDsaExtraExecutionGas(identity.publicKey)
    ).toString()
    // Without an account the batch is priced for review and never signed.
    const inactiveSender =
      !accessKey &&
      allowInactiveSender &&
      canActivateNearAccount(sender, identity.publicKey) &&
      (await options.rpc.getAccount(sender)) === null
    const signingKey = inactiveSender
      ? (
          await resolveNearTransactionSender({
            signerId: sender,
            publicKey: identity.publicKey,
            account: null,
            accessKey: null,
            allowInactiveSender,
            fullAccessMessage: '',
            rpc: options.rpc
          })
        ).accessKey
      : accessKey?.permission.kind === 'full-access'
        ? accessKey
        : null
    if (!signingKey) {
      throw new Error(
        identity.kind === 'pea-near-transaction'
          ? NEAR_INCOGNITO_UNFUNDED_ERROR
          : 'RHEA Swap NEAR execution requires an active full-access key'
      )
    }
    const baseNonce = BigInt(signingKey.nonce)
    if (baseNonce + BigInt(requests.length) > MAXIMUM_U64) {
      throw new Error('RHEA Swap NEAR access-key nonce is exhausted')
    }
    const prepared: Awaited<ReturnType<NearMultichainSigningClient['prepare']>>[] = []
    try {
      for (const [index, request] of requests.entries()) {
        const command = await options.signer.prepare(context.chainAccount.scope.keyDomainId, {
          kind: identity.kind,
          chainId: context.chainAccount.scope.chainId,
          accountIndex: context.accountIndex,
          transaction: Object.freeze({
            chainId: context.chainAccount.scope.chainId,
            accountIndex: context.accountIndex,
            signerId: sender,
            receiverId: request.receiverId,
            nonce: (baseNonce + BigInt(index) + 1n).toString(),
            blockHash: signingKey.blockHash,
            actions: Object.freeze(
              request.actions.map(action =>
                action.type === 'transfer'
                  ? Object.freeze({ type: 'transfer' as const, depositYocto: action.deposit })
                  : Object.freeze({
                      type: 'functionCall' as const,
                      methodName: action.methodName,
                      args: encodeNearDAppFunctionArgs(action.args),
                      gas: action.gas,
                      depositYocto: action.deposit
                    })
              )
            )
          })
        })
        if (
          (command.execution.kind === 'external' &&
            command.execution.request.encoding !== 'base64') ||
          command.summary.schema !== 'near.transaction.v1' ||
          command.summary.fields.signerId !== sender ||
          command.summary.fields.receiverId !== request.receiverId
        ) {
          await options.signer
            .cancel(context.chainAccount.scope.keyDomainId, command.commandId)
            .catch(() => {})
          throw new Error('RHEA Swap NEAR transaction does not match its signer or receiver')
        }
        prepared.push(command)
      }
    } catch (error) {
      await cancelPreparedCommands(context.chainAccount.scope, prepared)
      throw error
    }
    const fingerprints = prepared.map(command => command.payloadFingerprint.digestHex)
    return Object.freeze({
      inactiveSender,
      prepared,
      commands: Object.freeze(
        prepared.map(command =>
          Object.freeze({
            commandId: command.commandId,
            payloadFingerprint: command.payloadFingerprint.digestHex
          })
        )
      ),
      summaries: Object.freeze(prepared.map(command => command.summary)),
      payloadFingerprint: await fingerprintBatch(fingerprints),
      expiresAt: Math.min(...prepared.map(command => command.expiresAt)),
      networkFeeYocto,
      maximumFeeYocto
    })
  }

  async function cancelPreparedCommands(
    scope: TransactionAccountScope,
    prepared: readonly { readonly commandId: SigningCommandId }[]
  ): Promise<void> {
    await Promise.all(
      prepared.map(command =>
        options.signer.cancel(scope.keyDomainId, command.commandId).catch(() => {})
      )
    )
  }

  async function publicPrivateMoveDeposit(
    quoteHandle: string,
    sender: string,
    binding: RheaSwapTransactionBinding,
    plan: RheaSwapNearTransactionBatchPlan
  ): Promise<readonly NearTransactionRequest[] | null> {
    const build = await options.service.readPreparedBuild(quoteHandle)
    if (
      build.request?.confidentiality !== 'basic' ||
      build.fromChain !== 'near' ||
      build.toChain !== 'near'
    ) {
      return null
    }
    const quote = await options.service.readQuoteSecurityContext(quoteHandle)
    const purpose = quote.scope?.purpose
    if (purpose !== 'public-private-move' && purpose !== 'public-private-send') return null
    const rawDeposit =
      build.raw.deposit && typeof build.raw.deposit === 'object'
        ? (build.raw.deposit as { memo?: unknown; depositMemo?: unknown })
        : undefined
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
    const executionAddress =
      'depositAddress' in build.execution ? build.execution.depositAddress : undefined
    const accepted = acceptNearDirectDeposit({
      depositAddress: build.deposit?.depositAddress ?? executionAddress,
      memo: text(rawDeposit?.memo) ?? text(build.raw.memo),
      depositMemo: text(rawDeposit?.depositMemo) ?? text(build.raw.depositMemo)
    })
    if (!accepted.ok) throw new Error(accepted.error)
    const recipient = quote.request.recipient
    // EXACT_OUTPUT requests carry the recipient amount in amountIn; the debit comes from the build.
    const quotedAmount =
      quote.request.swapType === 'EXACT_OUTPUT' ? build.estimatedOut : build.amountIn
    if (
      !recipient ||
      quote.request.sender !== sender ||
      quote.request.amountIn !== quotedAmount ||
      build.amountIn !== plan.amountIn ||
      accepted.depositAddress === recipient ||
      accepted.depositAddress === sender
    ) {
      throw new Error('Confidential NEAR deposit does not match its quote')
    }
    const native = isNearWrapSwapSource(
      binding.origin.chainId,
      binding.origin.assetId,
      binding.origin.protocolAssetId,
      plan.tokenIn
    )
    const wrapped = binding.origin.assetId === NEAR_MAINNET_WRAPPED_ASSET_ID
    const actions =
      native || wrapped
        ? await wrapDepositActions(
            sender,
            accepted.depositAddress,
            plan.amountIn,
            native ? undefined : false
          )
        : await fungibleDepositActions(
            binding.origin.protocolAssetId,
            sender,
            accepted.depositAddress,
            plan.amountIn
          )
    assertDirectDepositActions(
      actions.actions,
      accepted.depositAddress,
      recipient,
      sender,
      plan.amountIn
    )
    if (actions.receiverId === recipient || actions.receiverId === accepted.depositAddress) {
      throw new Error('Confidential NEAR deposit does not match its quote')
    }
    return parseNearDAppTransactionBatch([
      {
        transactions: [
          {
            receiverId: actions.receiverId,
            actions: actions.actions.map(action => ({
              methodName: action.methodName,
              args: action.args,
              gas: action.gas,
              deposit: action.depositYocto
            }))
          }
        ]
      }
    ])
  }

  async function wrapDepositActions(
    sender: string,
    depositAddress: string,
    amountRaw: string,
    wrapShortfall: false | undefined
  ): Promise<Readonly<{ receiverId: string; actions: readonly NearIntentsDepositAction[] }>> {
    const [balance, signerRegistered, recipientRegistered] = await Promise.all([
      options.rpc.getFungibleTokenBalance(WRAP_NEAR_CONTRACT_ID, sender),
      options.rpc.isFungibleTokenAccountRegistered(WRAP_NEAR_CONTRACT_ID, sender),
      options.rpc.isTransferRecipientRegistered(WRAP_NEAR_CONTRACT_ID, depositAddress)
    ])
    if (
      balance.contractId !== WRAP_NEAR_CONTRACT_ID ||
      balance.accountId !== sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(balance.amountRaw) ||
      typeof signerRegistered !== 'boolean' ||
      typeof recipientRegistered !== 'boolean'
    ) {
      throw new Error('RHEA Swap NEAR wrapped balance does not match the signer')
    }
    const plan = buildNearIntentsDepositActions({
      signerId: sender,
      depositAddress,
      amountYocto: BigInt(amountRaw),
      wrappedBalanceYocto: BigInt(balance.amountRaw),
      signerRegistered,
      recipientRegistered,
      ...(wrapShortfall === undefined ? {} : { wrapShortfall })
    })
    if (plan.receiverId !== WRAP_NEAR_CONTRACT_ID || plan.amountYocto !== BigInt(amountRaw)) {
      throw new Error('Confidential NEAR deposit does not match its quote')
    }
    return plan
  }

  async function fungibleDepositActions(
    protocolAssetId: string,
    sender: string,
    depositAddress: string,
    amountRaw: string
  ): Promise<Readonly<{ receiverId: string; actions: readonly NearIntentsDepositAction[] }>> {
    const contractId = nearConfidentialDepositContractId(protocolAssetId)
    if (!contractId || contractId === WRAP_NEAR_CONTRACT_ID) {
      throw new Error('Confidential NEAR deposit does not match its quote')
    }
    const [balance, recipientRegistered] = await Promise.all([
      options.rpc.getFungibleTokenBalance(contractId, sender),
      options.rpc.isTransferRecipientRegistered(contractId, depositAddress)
    ])
    if (
      balance.contractId !== contractId ||
      balance.accountId !== sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(balance.amountRaw) ||
      typeof recipientRegistered !== 'boolean'
    ) {
      throw new Error('NEAR token balance does not match the signer')
    }
    if (BigInt(balance.amountRaw) < BigInt(amountRaw)) {
      throw new Error('NEAR token balance is insufficient')
    }
    const plan = buildNearConfidentialFungibleDepositActions({
      contractId,
      originAssetId: protocolAssetId,
      depositAddress,
      amountRaw: BigInt(amountRaw),
      recipientRegistered
    })
    if (plan.receiverId !== contractId || plan.amountRaw !== BigInt(amountRaw)) {
      throw new Error('Confidential NEAR deposit does not match its quote')
    }
    return plan
  }

  function assertDirectDepositActions(
    actions: readonly NearIntentsDepositAction[],
    depositAddress: string,
    recipient: string,
    sender: string,
    amountRaw: string
  ): void {
    let transfers = 0
    for (const action of actions) {
      if (action.methodName === 'ft_transfer') {
        transfers += 1
        if (
          action.args.receiver_id !== depositAddress ||
          action.args.receiver_id === recipient ||
          action.args.amount !== amountRaw ||
          Object.prototype.hasOwnProperty.call(action.args, 'memo')
        ) {
          throw new Error('Confidential NEAR deposit does not match its quote')
        }
        continue
      }
      if (action.methodName === 'storage_deposit') {
        const account = action.args.account_id
        if (account === recipient || (account !== depositAddress && account !== sender)) {
          throw new Error('Confidential NEAR deposit does not match its quote')
        }
        continue
      }
      if (action.methodName !== 'near_deposit') {
        throw new Error('Confidential NEAR deposit does not match its quote')
      }
    }
    if (transfers !== 1) throw new Error('Confidential NEAR deposit does not match its quote')
  }

  function assertBinding(
    plan: RheaSwapNearTransactionBatchPlan,
    binding: RheaSwapTransactionBinding,
    sender: string,
    chainId: string
  ): void {
    if (
      plan.chain !== 'near' ||
      binding.quoteHandle !== plan.quoteHandle ||
      binding.executionId !== plan.executionId ||
      binding.origin.protocolChainId !== plan.chain ||
      binding.origin.chainId !== chainId ||
      binding.sender !== sender ||
      plan.amountIn !== binding.originAmountRaw ||
      plan.transactions.some(transaction =>
        transaction.signerId === null ? false : transaction.signerId !== sender
      )
    ) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    isNearWrapSwapSource(
      chainId,
      binding.origin.assetId,
      binding.origin.protocolAssetId,
      plan.tokenIn
    )
  }

  async function resolveSigningIdentity(requestedSender: string): Promise<{
    context: ActiveNearTransferContext
    sender: string
    publicKey: string
    kind: 'near-transaction' | 'pea-near-transaction'
  }> {
    const loaded = await loadSupportedContext()
    const requested = parseNearAccountId(requestedSender, 'RHEA Swap NEAR sender')
    if (requested === loaded.sender) {
      return Object.freeze({
        context: loaded.context,
        sender: loaded.sender,
        publicKey: loaded.context.publicKey,
        kind: 'near-transaction'
      })
    }
    if (!/^[0-9a-f]{64}$/.test(requested)) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    const source = loaded.context.keyDomainSource
    let derived: Readonly<{ address: string }> | null = null
    if (
      supportsNearPrivateExecution(source, loaded.context.accountIndex) &&
      options.deriveNearPea
    ) {
      try {
        derived = await options.deriveNearPea(
          loaded.context.chainAccount.scope.keyDomainId,
          loaded.context.accountIndex
        )
      } catch {
        derived = null
      }
    }
    if (!derived || derived.address !== requested || derived.address === loaded.sender) {
      throw new Error(NEAR_INCOGNITO_UNFUNDED_ERROR)
    }
    return Object.freeze({
      context: loaded.context,
      sender: requested,
      publicKey: nearPublicKeyFromImplicitAccountId(requested),
      kind: 'pea-near-transaction'
    })
  }

  async function loadSupportedContext(): Promise<{
    context: ActiveNearTransferContext
    sender: string
  }> {
    const context = await options.loadContext()
    if (
      !context ||
      !keySourceSupportsChainFamily(context.keyDomainSource, 'near') ||
      context.chainAccount.identity.kind !== 'account-identifier'
    ) {
      throw new Error('RHEA Swap NEAR execution requires an active signing Account')
    }
    return Object.freeze({
      context,
      sender: parseNearAccountId(context.chainAccount.identity.value, 'RHEA Swap NEAR sender')
    })
  }

  async function nativeNearWrapBatch(
    plan: RheaSwapNearTransactionBatchPlan,
    sender: string,
    transactions: readonly NearWrapTransaction[],
    fullAmount: boolean
  ): Promise<readonly NearWrapTransaction[]> {
    const [balance, registered] = await Promise.all([
      options.rpc.getFungibleTokenBalance('wrap.near', sender),
      options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender)
    ])
    if (
      balance.contractId !== 'wrap.near' ||
      balance.accountId !== sender ||
      typeof registered !== 'boolean'
    ) {
      throw new Error('RHEA Swap NEAR wrapped balance does not match the signer')
    }
    // A native NEAR swap wraps the full amount. Existing wNEAR stays in the account.
    // The signer pays wrap.near registration inside near_deposit. Do not fund it from another account.
    return prepareRheaSwapNativeNearBatch({
      transactions,
      amountIn: plan.amountIn,
      wrappedBalanceRaw: fullAmount ? '0' : balance.amountRaw,
      registered
    })
  }

  async function nearSigningExtraGas(sender: string): Promise<bigint> {
    const context = await options.loadContext()
    if (
      !context ||
      context.chainAccount.identity.kind !== 'account-identifier' ||
      context.chainAccount.identity.value !== sender
    ) {
      return 0n
    }
    return nearMlDsaExtraExecutionGas(context.publicKey)
  }

  async function readNearDirectNativeHold(
    quoteHandle: string,
    senderValue: string
  ): Promise<string> {
    const sender = parseNearAccountId(senderValue, 'RHEA Swap NEAR sender')
    const quote = await options.service.readQuoteSecurityContext(quoteHandle)
    if (quote.request.sender !== sender) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    const plan = await options.service.readNearTransactionBatchPlan(quoteHandle)
    if (plan.chain !== 'near' || !isNearNativeHoldToken(plan.tokenIn)) {
      throw new Error('RHEA Swap NEAR quote source does not match its asset')
    }
    const transactions = await skipRegisteredNearSwapStorage(
      parsePlanTransactions(plan),
      sender,
      options.rpc
    )
    await options.rpc.assertExpectedChain()
    const [account, registered, gasPriceRaw, costs] = await Promise.all([
      options.rpc.getAccount(sender),
      options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender),
      options.rpc.getGasPrice(),
      options.rpc.getNativeTransferCostConfig()
    ])
    if (
      !account ||
      account.accountId !== sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(account.amountRaw) ||
      !Number.isSafeInteger(account.storageUsage) ||
      account.storageUsage < 0 ||
      typeof registered !== 'boolean' ||
      !/^(?:0|[1-9][0-9]*)$/.test(gasPriceRaw) ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.minGasPurchasePriceRaw) ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.storageAmountPerByteRaw)
    ) {
      throw new Error('RHEA Swap NEAR account balance is unavailable')
    }
    const spot = BigInt(gasPriceRaw)
    const minimum = BigInt(costs.minGasPurchasePriceRaw)
    const hold = nearDirectNativeHoldYocto({
      transactions,
      amountIn: plan.amountIn,
      registered,
      gasPriceYocto: spot > minimum ? spot : minimum,
      signerId: sender,
      costs,
      extraExecutionGas: await nearSigningExtraGas(sender),
      storageReserveYocto: nearAccountStorageReserveYocto(
        BigInt(account.storageUsage),
        BigInt(costs.storageAmountPerByteRaw)
      )
    })
    return hold.toString()
  }

  async function readNearDirectNetworkFee(
    quoteHandle: string,
    senderValue: string
  ): Promise<string> {
    const sender = parseNearAccountId(senderValue, 'RHEA Swap NEAR sender')
    const quote = await options.service.readQuoteSecurityContext(quoteHandle)
    if (quote.request.sender !== sender) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    const plan = await options.service.readNearTransactionBatchPlan(quoteHandle)
    if (plan.chain !== 'near') {
      throw new Error('RHEA Swap NEAR quote source does not match its asset')
    }
    const parsed = parsePlanTransactions(plan)
    await options.rpc.assertExpectedChain()
    const transactions = capRheaSwapAttachedGas(
      isNearNativeHoldToken(plan.tokenIn)
        ? await nativeNearWrapBatch(plan, sender, parsed, quote.request.tokenIn?.isNative === true)
        : parsed
    )
    const [gasPriceRaw, costs] = await Promise.all([
      options.rpc.getGasPrice(),
      options.rpc.getNativeTransferCostConfig()
    ])
    return nearDirectExpectedFeeYocto(
      transactions,
      gasPriceRaw,
      costs,
      await nearSigningExtraGas(sender)
    )
  }

  async function readWrapAccount(sender: string): Promise<{
    readonly amountRaw: string
    readonly registered: boolean
  }> {
    const [balance, registered] = await Promise.all([
      options.rpc.getFungibleTokenBalance('wrap.near', sender),
      options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender)
    ])
    if (
      balance.contractId !== 'wrap.near' ||
      balance.accountId !== sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(balance.amountRaw) ||
      typeof registered !== 'boolean'
    ) {
      throw new Error('RHEA Swap NEAR wrapped balance does not match the signer')
    }
    return Object.freeze({ amountRaw: balance.amountRaw, registered })
  }

  async function buildDirectExchange(
    sender: string,
    kind: PendingNearWrapExchange['kind'],
    amountYocto: bigint
  ): Promise<{
    readonly plan: NearWrapExchangePlan
    readonly requests: readonly NearWrapTransaction[]
  }> {
    await options.rpc.assertExpectedChain()
    const account = await readWrapAccount(sender)
    const plan =
      kind === 'direct-wrap'
        ? buildNearDirectWrapExchange({
            signerId: sender,
            amountYocto,
            signerRegistered: account.registered
          })
        : guardNearDirectUnwrap({
            amountYocto,
            wrappedBalanceYocto: BigInt(account.amountRaw)
          })
    const requests = wrapExchangeTransactions(sender, plan)
    await assertNativeNearBalance(sender, requests)
    return Object.freeze({ plan, requests })
  }

  async function buildExchange(
    exchangeId: string,
    { sender: senderValue, kind: kindValue, amountYocto: amountValue }: DirectInput
  ) {
    parseExchangeId(exchangeId)
    if (!isDirectWrapKind(kindValue)) throw new Error('NEAR wrap exchange is invalid')
    const amountYocto = BigInt(parseDirectAmount(amountValue))
    const requested = parseNearAccountId(senderValue, 'NEAR wrap sender')
    const identity = await resolveSigningIdentity(requested)
    if (identity.sender !== requested) {
      throw new Error('NEAR wrap exchange signer does not match the active account')
    }
    const { plan, requests } = await buildDirectExchange(identity.sender, kindValue, amountYocto)
    const signed = await prepareNearSigningBatch(identity, requests)
    const pending = parseDirectPending({
      schemaVersion: 1,
      quoteHandle: exchangeId,
      kind: kindValue,
      amountYocto: amountYocto.toString(),
      chainId: identity.context.chainAccount.scope.chainId,
      sender: identity.sender,
      scope: {
        keyDomainId: identity.context.chainAccount.scope.keyDomainId,
        accountId: identity.context.chainAccount.scope.accountId
      },
      commands: signed.commands,
      signedTransactions: [],
      payloadFingerprint: signed.payloadFingerprint,
      actionFingerprint: await fingerprintBatch([JSON.stringify(plan.actions)]),
      expiresAt: signed.expiresAt
    })
    return {
      pending,
      review: Object.freeze({
        quoteHandle: exchangeId,
        executionId: exchangeId,
        chainId: pending.chainId,
        sender: identity.sender,
        summaries: signed.summaries,
        payloadFingerprint: pending.payloadFingerprint,
        expiresAt: pending.expiresAt,
        networkFeeYocto: signed.networkFeeYocto,
        maximumFeeYocto: signed.maximumFeeYocto,
        storageReserveYocto: '0',
        attachedDepositsYocto: requests
          .reduce(
            (total, transaction) =>
              total + transaction.actions.reduce((sum, action) => sum + BigInt(action.deposit), 0n),
            0n
          )
          .toString()
      })
    }
  }

  async function readDirectExchangeSpendable(
    senderValue: unknown,
    kindValue: unknown
  ): Promise<string> {
    if (!isDirectWrapKind(kindValue)) throw new Error('NEAR wrap exchange is invalid')
    const requested = parseNearAccountId(senderValue, 'NEAR wrap sender')
    const identity = await resolveSigningIdentity(requested)
    if (identity.sender !== requested) {
      throw new Error('NEAR wrap exchange signer does not match the active account')
    }
    const account = await readWrapAccount(identity.sender)
    if (kindValue === 'direct-unwrap') return account.amountRaw
    const probe = buildNearDirectWrapExchange({
      signerId: identity.sender,
      amountYocto: 1n,
      signerRegistered: account.registered
    })
    const requests = wrapExchangeTransactions(identity.sender, probe)
    const [native, gasPrice, costs] = await Promise.all([
      options.rpc.getAccount(identity.sender),
      options.rpc.getGasPrice(),
      options.rpc.getNativeTransferCostConfig()
    ])
    if (
      !native ||
      native.accountId !== identity.sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(native.amountRaw) ||
      !/^(?:0|[1-9][0-9]*)$/.test(gasPrice) ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.minGasPurchasePriceRaw)
    ) {
      throw new Error('RHEA Swap NEAR account balance is unavailable')
    }
    const spot = BigInt(gasPrice)
    const minimum = BigInt(costs.minGasPurchasePriceRaw)
    const required = nearSwapNativeRequiredYocto(
      requests,
      spot > minimum ? spot : minimum,
      identity.sender,
      costs,
      await nearSigningExtraGas(identity.sender)
    )
    const overhead =
      required -
      1n +
      nearAccountStorageReserveYocto(
        BigInt(native.storageUsage),
        BigInt(costs.storageAmountPerByteRaw)
      )
    const balance = BigInt(native.amountRaw)
    return (balance > overhead ? balance - overhead : 0n).toString()
  }

  async function assertNativeNearBalance(
    sender: string,
    requests: readonly NearWrapTransaction[],
    stationPaysGas = false
  ): Promise<void> {
    const [account, gasPrice, costs] = await Promise.all([
      options.rpc.getAccount(sender),
      options.rpc.getGasPrice(),
      options.rpc.getNativeTransferCostConfig()
    ])
    if (
      !account ||
      account.accountId !== sender ||
      !/^(?:0|[1-9][0-9]*)$/.test(account.amountRaw) ||
      !/^(?:0|[1-9][0-9]*)$/.test(gasPrice) ||
      !/^(?:0|[1-9][0-9]*)$/.test(costs.minGasPurchasePriceRaw)
    ) {
      throw new Error('RHEA Swap NEAR account balance is unavailable')
    }
    const spot = BigInt(gasPrice)
    const minimum = BigInt(costs.minGasPurchasePriceRaw)
    const purchasePrice = spot > minimum ? spot : minimum
    const extraGas = await nearSigningExtraGas(sender)
    const required = nearSwapNativeRequiredYocto(requests, purchasePrice, sender, costs, extraGas)
    const deposits =
      required - nearSwapPrepaidGasYocto(requests, purchasePrice, sender, costs, extraGas)
    // Attached deposits are principal. Gas Station only covers prepaid gas.
    if (BigInt(account.amountRaw) < deposits) {
      throw new Error(formatNearBalanceShortage(account.amountRaw, deposits.toString()))
    }
    if (!stationPaysGas && BigInt(account.amountRaw) < required) {
      throw new Error(formatNearBalanceShortage(account.amountRaw, required.toString()))
    }
  }

  return {
    ...quoted,
    direct,
    /** Native NEAR the prepared batch attaches, wrapped swap amount included, and its gas. */
    async readPendingFunding(quoteHandle: string) {
      const pending = await options.pending.get(quoteHandle)
      if (pending?.nativeDepositsYocto === undefined) return null
      return {
        depositsRaw: pending.nativeDepositsYocto,
        transactionCount: pending.commands.length,
        ...(pending.inactiveSenderFeeYocto === undefined
          ? {}
          : { inactiveSenderFeeRaw: pending.inactiveSenderFeeYocto })
      }
    },
    readNearDirectNativeHold,
    readNearDirectNetworkFee,
    readDirectExchangeSpendable
  }
}

export function createBackgroundBatchExecution(
  service: RheaSwapService,
  settings?: ChainEndpointSettings,
  refreshChainBalances?: BatchOptions['refreshChainBalances']
) {
  const network = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
  const storage = new IndexedDbStorageV2Repository()
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const signer = createNearSigner(rpc)
  return createBatchExecution({
    service,
    signer,
    deriveNearPea: (keyDomainId, accountIndex) => signer.deriveNearPea(keyDomainId, accountIndex),
    rpc,
    pending: new ChromeSessionRheaSwapPendingStore('near', parsePending),
    directPending: new ChromeSessionRheaSwapPendingStore('nearWrap', parseDirectPending),
    repository: new IndexedDbTransactionRepository(),
    loadContext: () => loadActiveNearTransferContext(storage, network.chainId),
    scheduleMonitoring: async () => {
      await Promise.all([
        chrome.alarms.create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 }),
        chrome.alarms.create(NEAR_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
      ])
    },
    refreshChainBalances
  })
}
