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
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseSigningCommandId, type SigningCommandId } from '@/core/keyring/ports'
import type {
  RheaSwapNearTransactionBatchPlan,
  RheaSwapNearTransactionBatchReview,
  RheaSwapSignedOrderResult
} from '@/core/services/rhea-swap'
import type { RheaSwapService } from './rhea-swap-service'
import {
  isNearWrapSwapSource,
  nearDirectNativeHoldYocto,
  nearSwapNativeRequiredYocto,
  prepareRheaSwapNativeNearBatch,
  spendRheaSwapWrappedNear,
  type NearWrapTransaction
} from '@/core/services/rhea-swap/rhea-swap-near-wrap'
import { NEAR_INCOGNITO_UNFUNDED_ERROR } from '@/core/services/rhea-swap/rhea-swap-near-private-route'
import { getNearSwapTransactionLabel } from '@/core/services/rhea-swap/near-swap-transaction-label'
import { acceptNearDirectDeposit } from '@/core/chains/near/near-incognito-move'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes,
  nearMlDsaExtraExecutionGas
} from '@/infrastructure/chains/near/near-network-fee'
import type { NearNativeTransferCostConfig } from '@/infrastructure/chains/near/near-rpc-types'
import {
  parseRheaSwapTransactionBinding,
  parseTransactionEventId,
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
  createConfiguredNearRpcClient,
  formatNearBalanceShortage,
  NearRpcError,
  type NearReadRpc
} from '@/infrastructure/chains/near'
import type { NearCommitBroadcastRpc } from '@/infrastructure/chains/near/near-rpc-types'
import {
  NearMultichainSigningClient as NearSigner,
  readNearFullAccessKey,
  type NearMultichainSigningClient
} from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { TransactionRepository } from '@/ports/repositories'
import { credentialSession } from './credential-session'
import { nearLedgerSigningBridge } from './ledger-signing-bridge'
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
  readRheaSwapStoredString as readString,
  type RheaSwapPendingStore
} from './rhea-swap-pending-store'
import {
  applyRheaSwapNativeBroadcast,
  applyRheaSwapNativeFailure,
  completeRheaSwapExecution,
  persistRheaSwapNativeGraph,
  recoverRheaSwapExecutions,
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
  const status = result.status
  if (!isRecord(status)) {
    throw new NearSwapCommitError('RHEA Swap NEAR transaction did not execute', 'invalid')
  }
  if (typeof status.SuccessValue === 'string' && Object.keys(status).length === 1) return
  if ('Failure' in status) {
    throw new NearSwapCommitError(
      `RHEA Swap NEAR transaction failed: ${boundedNearFailure(status.Failure)}`,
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

type PendingNearExecution = Readonly<{
  schemaVersion: 1
  quoteHandle: string
  executionId: string
  chainId: string
  sender: string
  scope: TransactionAccountScope
  commands: readonly PendingNearCommand[]
  sourceLabels?: readonly string[]
  signedTransactions: readonly PendingNearSignedTransaction[]
  payloadFingerprint: string
  expiresAt: number
  graphSuffix: string
  graphCreatedAt: number
  binding: RheaSwapTransactionBinding
  planFingerprint?: string
}>

type PendingNearWrapExchange = Readonly<{
  schemaVersion: 1
  quoteHandle: string
  kind: 'direct-wrap' | 'direct-unwrap'
  amountYocto: string
  chainId: string
  sender: string
  scope: TransactionAccountScope
  commands: readonly PendingNearCommand[]
  signedTransactions: readonly PendingNearSignedTransaction[]
  payloadFingerprint: string
  actionFingerprint: string
  expiresAt: number
}>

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

function parsePending(value: unknown): PendingNearExecution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Stored RHEA Swap NEAR execution is invalid')
  }
  const record = value as Record<string, unknown>
  const required = [
    'schemaVersion',
    'quoteHandle',
    'executionId',
    'chainId',
    'sender',
    'scope',
    'commands',
    'signedTransactions',
    'payloadFingerprint',
    'expiresAt',
    'graphSuffix',
    'graphCreatedAt',
    'binding'
  ]
  if (
    record.schemaVersion !== 1 ||
    Object.keys(record).length !==
      required.length +
        (Object.prototype.hasOwnProperty.call(record, 'planFingerprint') ? 1 : 0) +
        (Object.prototype.hasOwnProperty.call(record, 'sourceLabels') ? 1 : 0) ||
    required.some(key => !Object.prototype.hasOwnProperty.call(record, key)) ||
    Object.keys(record).some(
      key => ![...required, 'planFingerprint', 'sourceLabels'].includes(key)
    ) ||
    !record.scope ||
    typeof record.scope !== 'object' ||
    Array.isArray(record.scope) ||
    !Array.isArray(record.commands) ||
    record.commands.length === 0 ||
    record.commands.length > 16 ||
    (record.sourceLabels !== undefined &&
      (!Array.isArray(record.sourceLabels) ||
        record.sourceLabels.length !== record.commands.length)) ||
    !Array.isArray(record.signedTransactions) ||
    record.signedTransactions.length > record.commands.length ||
    !Number.isSafeInteger(record.expiresAt) ||
    (record.expiresAt as number) <= 0 ||
    !Number.isSafeInteger(record.graphCreatedAt) ||
    (record.graphCreatedAt as number) < 0
  ) {
    throw new Error('Stored RHEA Swap NEAR fields are invalid')
  }
  const scope = record.scope as Record<string, unknown>
  if (
    Object.keys(scope).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(scope, 'keyDomainId') ||
    !Object.prototype.hasOwnProperty.call(scope, 'accountId')
  ) {
    throw new Error('Stored RHEA Swap NEAR scope is invalid')
  }
  const parseFingerprint = (candidate: unknown, label: string) => {
    const fingerprint = readString(candidate, label, 64)
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error(`${label} is invalid`)
    return fingerprint
  }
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
  const chainId = readString(record.chainId, 'Stored RHEA Swap NEAR chain', 64)
  if (!chainId.startsWith('near:')) throw new Error('Stored RHEA Swap NEAR chain is invalid')
  const planFingerprint =
    record.planFingerprint === undefined
      ? undefined
      : parseFingerprint(record.planFingerprint, 'Stored RHEA Swap NEAR plan fingerprint')
  return Object.freeze({
    schemaVersion: 1,
    quoteHandle: readString(record.quoteHandle, 'RHEA Swap quote handle', 160),
    executionId: readString(record.executionId, 'RHEA Swap execution ID', 160),
    chainId,
    sender: parseNearAccountId(record.sender, 'Stored RHEA Swap NEAR sender'),
    scope: Object.freeze({
      keyDomainId: parseKeyDomainId(scope.keyDomainId),
      accountId: parseAccountId(scope.accountId)
    }),
    commands: Object.freeze(commands),
    ...(Array.isArray(record.sourceLabels)
      ? {
          sourceLabels: Object.freeze(
            record.sourceLabels.map((label, index) =>
              readString(label, `Stored RHEA Swap NEAR source label ${index}`, 80)
            )
          )
        }
      : {}),
    signedTransactions: Object.freeze(signedTransactions),
    payloadFingerprint: parseFingerprint(
      record.payloadFingerprint,
      'Stored RHEA Swap NEAR batch fingerprint'
    ),
    expiresAt: record.expiresAt as number,
    graphSuffix: readString(record.graphSuffix, 'RHEA Swap NEAR graph suffix', 80),
    graphCreatedAt: record.graphCreatedAt as number,
    binding: parseRheaSwapTransactionBinding(record.binding),
    ...(planFingerprint === undefined ? {} : { planFingerprint })
  })
}

async function fingerprintBatch(fingerprints: readonly string[]): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify(fingerprints))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface RheaSwapNearCoordinatorOptions {
  readonly service: Pick<
    RheaSwapService,
    | 'readNearTransactionBatchPlan'
    | 'readPreparedBuild'
    | 'readQuoteSecurityContext'
    | 'recordTransactionSubmission'
    | 'reportSubmission'
    | 'discard'
  >
  readonly signer: Pick<NearMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccessKey'
    | 'getAccount'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
    | 'getTransactionStatus'
    | 'getFungibleTokenBalance'
    | 'isFungibleTokenAccountRegistered'
    | 'isTransferRecipientRegistered'
  > &
    Pick<NearCommitBroadcastRpc, 'broadcastSignedTransactionAndWait'>
  readonly pending: RheaSwapPendingStore<PendingNearExecution>
  readonly directPending?: RheaSwapPendingStore<PendingNearWrapExchange>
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
  readonly now?: () => number
  readonly createId?: () => string
}

export async function handleRheaSwapNearMessage(
  coordinator: RheaSwapNearCoordinator,
  message: Readonly<Record<string, unknown>>
): Promise<
  | {
      result:
        | RheaSwapSignedOrderResult
        | RheaSwapNearTransactionBatchReview
        | { holdRaw: string }
        | { networkFeeRaw: string }
        | { spendableRaw: string }
        | { exchangeId: string; sourceHash: string; transactionId: string }
    }
  | { success: true }
> {
  const quoteHandle = message.quoteHandle as string
  switch (message.type) {
    case 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD':
      return {
        result: {
          holdRaw: await coordinator.readNearDirectNativeHold(quoteHandle, message.sender as string)
        }
      }
    case 'READ_RHEA_SWAP_NEAR_NETWORK_FEE':
      return {
        result: {
          networkFeeRaw: await coordinator.readNearDirectNetworkFee(
            quoteHandle,
            message.sender as string
          )
        }
      }
    case 'PREPARE_RHEA_SWAP_NEAR':
      return { result: await coordinator.prepare(quoteHandle, message.binding) }
    case 'CONFIRM_RHEA_SWAP_NEAR':
      return {
        result: await coordinator.confirm(quoteHandle, message.payloadFingerprint as string)
      }
    case 'CANCEL_RHEA_SWAP_NEAR':
      await coordinator.cancel(quoteHandle)
      return { success: true }
    case 'PREPARE_NEAR_WRAP_EXCHANGE':
      return {
        result: await coordinator.prepareDirectExchange(
          message.sender,
          message.kind,
          message.amountYocto
        )
      }
    case 'CONFIRM_NEAR_WRAP_EXCHANGE':
      return {
        result: await coordinator.confirmDirectExchange(
          message.exchangeId,
          message.payloadFingerprint
        )
      }
    case 'CANCEL_NEAR_WRAP_EXCHANGE':
      await coordinator.cancelDirectExchange(message.exchangeId)
      return { success: true }
    case 'READ_NEAR_WRAP_EXCHANGE_SPENDABLE':
      return {
        result: {
          spendableRaw: await coordinator.readDirectExchangeSpendable(message.sender, message.kind)
        }
      }
    default:
      throw new Error('Invalid RHEA Swap NEAR message')
  }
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
    !Array.isArray(record.commands) ||
    record.commands.length === 0 ||
    record.commands.length > 16 ||
    !Array.isArray(record.signedTransactions) ||
    record.signedTransactions.length > record.commands.length ||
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
  const fingerprint = (candidate: unknown, label: string) => {
    const parsed = readString(candidate, label, 64)
    if (!/^[0-9a-f]{64}$/.test(parsed)) throw new Error(`${label} is invalid`)
    return parsed
  }
  return Object.freeze({
    schemaVersion: 1,
    quoteHandle: readString(record.quoteHandle, 'NEAR wrap exchange', 160),
    kind: record.kind,
    amountYocto: parseDirectAmount(record.amountYocto),
    chainId,
    sender: parseNearAccountId(record.sender, 'Stored NEAR wrap exchange sender'),
    scope: Object.freeze({
      keyDomainId: parseKeyDomainId(scope.keyDomainId),
      accountId: parseAccountId(scope.accountId)
    }),
    commands: Object.freeze(
      record.commands.map((command, index): PendingNearCommand => {
        if (!command || typeof command !== 'object' || Array.isArray(command)) {
          throw new Error(`Stored NEAR wrap exchange command ${index} is invalid`)
        }
        const fields = command as Record<string, unknown>
        if (Object.keys(fields).length !== 2) {
          throw new Error(`Stored NEAR wrap exchange command ${index} is invalid`)
        }
        return Object.freeze({
          commandId: parseSigningCommandId(
            readString(fields.commandId, `Stored NEAR wrap exchange command ${index}`, 128)
          ),
          payloadFingerprint: fingerprint(
            fields.payloadFingerprint,
            `Stored NEAR wrap exchange command fingerprint ${index}`
          )
        })
      })
    ),
    signedTransactions: Object.freeze(
      record.signedTransactions.map((signed, index): PendingNearSignedTransaction => {
        if (!signed || typeof signed !== 'object' || Array.isArray(signed)) {
          throw new Error(`Stored NEAR wrap exchange transaction ${index} is invalid`)
        }
        const fields = signed as Record<string, unknown>
        if (Object.keys(fields).length !== 2) {
          throw new Error(`Stored NEAR wrap exchange transaction ${index} is invalid`)
        }
        return Object.freeze({
          transaction: parseCanonicalBase64(
            fields.transaction,
            `Stored NEAR wrap exchange transaction ${index}`
          ),
          sourceHash: parseNearBase58(
            fields.sourceHash,
            32,
            `Stored NEAR wrap exchange transaction hash ${index}`
          )
        })
      })
    ),
    payloadFingerprint: fingerprint(record.payloadFingerprint, 'NEAR wrap exchange fingerprint'),
    actionFingerprint: fingerprint(record.actionFingerprint, 'NEAR wrap exchange actions'),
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
      status: 'broadcast',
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
      status: 'broadcast',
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

async function applyNearWrapOriginBroadcast(input: {
  repository: Pick<TransactionRepository, 'get' | 'applySegmentEvent'>
  graph: TransactionGraph
  originId: TransactionSegmentId
  sourceHash: string
  createId: () => string
  now: () => number
}): Promise<TransactionGraph> {
  const { repository, originId, sourceHash, createId, now } = input
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current =
      attempt === 0
        ? input.graph
        : await repository.get(input.graph.root.scope, input.graph.root.id)
    const origin = current?.segments.find(segment => segment.id === originId)
    if (!current || !origin) throw new Error('NEAR wrap exchange graph was not found')
    if (
      origin.status === 'broadcast' ||
      origin.status === 'confirming' ||
      origin.status === 'final'
    ) {
      if (origin.evidence?.transactionHash !== sourceHash) {
        throw new Error('NEAR wrap exchange conflicts with an existing transaction')
      }
      return current
    }
    const result = await writeLocalActivity('applySegmentEvent', repository, {
      scope: current.root.scope,
      transactionId: current.root.id,
      segmentId: origin.id,
      event: Object.freeze({
        id: parseTransactionEventId(`event:near-wrap:broadcast:${createId()}`),
        status: 'broadcast',
        cause: 'progress',
        observedAt: now(),
        evidence: Object.freeze({ transactionHash: sourceHash, requiredConfirmations: 1 })
      }),
      expectedRootRevision: current.root.revision,
      expectedSegmentRevision: origin.revision
    })
    if (result.status === 'applied' && result.graph) return result.graph
    if (result.status !== 'revision-conflict') {
      throw new Error('NEAR wrap exchange broadcast evidence could not be persisted')
    }
  }
  throw new Error('NEAR wrap exchange broadcast evidence conflicted during persistence')
}

export class RheaSwapNearCoordinator {
  private readonly now: () => number
  private readonly createId: () => string
  private readonly confirming = new Map<
    string,
    { fingerprint: string; promise: Promise<unknown> }
  >()

  constructor(private readonly options: RheaSwapNearCoordinatorOptions) {
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
  }

  async prepare(
    quoteHandle: string,
    bindingValue: unknown
  ): Promise<RheaSwapNearTransactionBatchReview> {
    const plan = await this.options.service.readNearTransactionBatchPlan(quoteHandle)
    const build = await this.options.service.readPreparedBuild(quoteHandle)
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
    const binding = parseRheaSwapTransactionBinding(bindingValue)
    const identity = await this.resolveSigningIdentity(binding.sender)
    const { context, sender } = identity
    this.assertBinding(plan, binding, sender, context.chainAccount.scope.chainId)
    const originalRequests = parseNearDAppTransactionBatch([
      {
        transactions: plan.transactions.map(transaction => ({
          ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
          receiverId: transaction.receiverId,
          actions: transaction.actions
        }))
      }
    ])
    await this.options.rpc.assertExpectedChain()
    const directDeposit = await this.publicPrivateMoveDeposit(quoteHandle, sender, binding, plan)
    let requests = originalRequests
    if (directDeposit) {
      requests = directDeposit
      if (binding.origin.assetId === NEAR_MAINNET_NATIVE_ASSET_ID) {
        await this.assertNativeNearBalance(sender, requests)
      }
    } else if (
      isNearWrapSwapSource(
        context.chainAccount.scope.chainId,
        binding.origin.assetId,
        binding.origin.protocolAssetId,
        plan.tokenIn
      )
    ) {
      requests = await this.nativeNearWrapBatch(plan, sender, originalRequests, true)
      await this.assertNativeNearBalance(sender, requests)
    } else if (binding.origin.assetId === NEAR_MAINNET_WRAPPED_ASSET_ID) {
      const balance = await this.options.rpc.getFungibleTokenBalance('wrap.near', sender)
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
    const signed = await this.prepareNearSigningBatch(identity, requests)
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
      expiresAt: Math.min(binding.expiresAt, signed.expiresAt),
      graphSuffix: this.createId(),
      graphCreatedAt: this.now(),
      binding,
      ...(context.keyDomainSource.kind === 'hardware'
        ? { planFingerprint: await fingerprintBatch([JSON.stringify(plan.transactions)]) }
        : {})
    })
    try {
      await this.options.pending.put(pending)
    } catch (error) {
      await this.cancelPreparedCommands(identity, signed.prepared)
      throw error
    }
    return Object.freeze({
      quoteHandle: plan.quoteHandle,
      executionId: plan.executionId,
      chainId: pending.chainId,
      sender,
      summaries: signed.summaries,
      payloadFingerprint: pending.payloadFingerprint,
      expiresAt: pending.expiresAt,
      networkFeeYocto: signed.networkFeeYocto
    })
  }

  private async prepareNearSigningBatch(
    identity: {
      readonly context: ActiveNearTransferContext
      readonly sender: string
      readonly publicKey: string
      readonly kind: 'near-transaction' | 'pea-near-transaction'
    },
    requests: readonly NearWrapTransaction[]
  ): Promise<{
    readonly prepared: readonly Awaited<ReturnType<NearMultichainSigningClient['prepare']>>[]
    readonly commands: readonly PendingNearCommand[]
    readonly summaries: RheaSwapNearTransactionBatchReview['summaries']
    readonly payloadFingerprint: string
    readonly expiresAt: number
    readonly networkFeeYocto: string
  }> {
    const { context, sender } = identity
    const [accessKey, gasPriceRaw, costs] = await Promise.all([
      this.options.rpc.getAccessKey(sender, identity.publicKey),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
    ])
    // Price the requests that will be signed. A quote plan can be rewritten before this point.
    const networkFeeYocto = nearDirectExpectedFeeYocto(
      requests,
      gasPriceRaw,
      costs,
      nearMlDsaExtraExecutionGas(identity.publicKey)
    )
    if (!accessKey || accessKey.permission.kind !== 'full-access') {
      throw new Error(
        identity.kind === 'pea-near-transaction'
          ? NEAR_INCOGNITO_UNFUNDED_ERROR
          : 'RHEA Swap NEAR execution requires an active full-access key'
      )
    }
    const baseNonce = BigInt(accessKey.nonce)
    if (baseNonce + BigInt(requests.length) > MAXIMUM_U64) {
      throw new Error('RHEA Swap NEAR access-key nonce is exhausted')
    }
    const prepared: Awaited<ReturnType<NearMultichainSigningClient['prepare']>>[] = []
    try {
      for (const [index, request] of requests.entries()) {
        const command = await this.options.signer.prepare(context.chainAccount.scope.keyDomainId, {
          kind: identity.kind,
          chainId: context.chainAccount.scope.chainId,
          accountIndex: context.accountIndex,
          transaction: Object.freeze({
            chainId: context.chainAccount.scope.chainId,
            accountIndex: context.accountIndex,
            signerId: sender,
            receiverId: request.receiverId,
            nonce: (baseNonce + BigInt(index) + 1n).toString(),
            blockHash: accessKey.blockHash,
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
          (context.keyDomainSource.kind === 'hardware'
            ? context.keyDomainSource.vendor !== 'ledger' ||
              command.execution.kind !== 'external' ||
              command.execution.request.encoding !== 'base64'
            : command.execution.kind !== 'internal') ||
          command.summary.schema !== 'near.transaction.v1' ||
          command.summary.fields.signerId !== sender ||
          command.summary.fields.receiverId !== request.receiverId
        ) {
          await this.options.signer
            .cancel(context.chainAccount.scope.keyDomainId, command.commandId)
            .catch(() => {})
          throw new Error('RHEA Swap NEAR transaction does not match its signer or receiver')
        }
        prepared.push(command)
      }
    } catch (error) {
      await this.cancelPreparedCommands(identity, prepared)
      throw error
    }
    const fingerprints = prepared.map(command => command.payloadFingerprint.digestHex)
    return Object.freeze({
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
      networkFeeYocto
    })
  }

  private async cancelPreparedCommands(
    identity: { readonly context: ActiveNearTransferContext },
    prepared: readonly { readonly commandId: SigningCommandId }[]
  ): Promise<void> {
    await Promise.all(
      prepared.map(command =>
        this.options.signer
          .cancel(identity.context.chainAccount.scope.keyDomainId, command.commandId)
          .catch(() => {})
      )
    )
  }

  async hasSignedPending(quoteHandle: string): Promise<boolean> {
    const pending = await this.options.pending.get(quoteHandle)
    return pending !== null && pending.signedTransactions.length > 0
  }

  confirm(quoteHandle: string, fingerprint: string): Promise<RheaSwapSignedOrderResult> {
    const current = this.confirming.get(quoteHandle)
    if (current) {
      if (current.fingerprint !== fingerprint) {
        return Promise.reject(new Error('RHEA Swap NEAR review is unavailable or expired'))
      }
      return current.promise as Promise<RheaSwapSignedOrderResult>
    }
    const promise = this.confirmOnce(quoteHandle, fingerprint)
    this.confirming.set(quoteHandle, { fingerprint, promise })
    void promise
      .finally(() => {
        if (this.confirming.get(quoteHandle)?.promise === promise)
          this.confirming.delete(quoteHandle)
      })
      .catch(() => {})
    return promise
  }

  private async confirmOnce(
    quoteHandle: string,
    fingerprint: string
  ): Promise<RheaSwapSignedOrderResult> {
    let pending = await this.requirePending(quoteHandle, fingerprint)
    const { context, sender } = await this.resolveSigningIdentity(pending.sender)
    if (
      sender !== pending.sender ||
      context.chainAccount.scope.chainId !== pending.chainId ||
      context.chainAccount.scope.keyDomainId !== pending.scope.keyDomainId ||
      context.chainAccount.scope.accountId !== pending.scope.accountId
    ) {
      throw new Error('The active Account changed before RHEA Swap signing')
    }
    if (pending.binding.origin.assetId === NEAR_MAINNET_NATIVE_ASSET_ID) {
      const transactionId = parseTransactionId(`tx:rhea-near:${pending.graphSuffix}`)
      const existing = await this.options.repository.get(pending.scope, transactionId)
      const wrapAlreadyBroadcast = existing?.segments.some(
        segment =>
          segment.role === 'origin' &&
          (segment.status === 'broadcast' ||
            segment.status === 'confirming' ||
            segment.status === 'final')
      )
      if (!wrapAlreadyBroadcast) {
        try {
          const plan = await this.options.service.readNearTransactionBatchPlan(quoteHandle)
          this.assertBinding(plan, pending.binding, sender, pending.chainId)
          const directDeposit = await this.publicPrivateMoveDeposit(
            quoteHandle,
            sender,
            pending.binding,
            plan
          )
          const requests =
            directDeposit ??
            (await this.nativeNearWrapBatch(
              plan,
              sender,
              parseNearDAppTransactionBatch([
                {
                  transactions: plan.transactions.map(transaction => ({
                    ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
                    receiverId: transaction.receiverId,
                    actions: transaction.actions
                  }))
                }
              ]),
              true
            ))
          await this.assertNativeNearBalance(sender, requests)
        } catch (error) {
          await this.options.pending.delete(quoteHandle)
          throw error
        }
      }
    }
    if (pending.signedTransactions.length < pending.commands.length) {
      const plan = await this.options.service.readNearTransactionBatchPlan(quoteHandle)
      this.assertBinding(plan, pending.binding, sender, pending.chainId)
      if (
        pending.planFingerprint !== undefined &&
        (await fingerprintBatch([JSON.stringify(plan.transactions)])) !== pending.planFingerprint &&
        (await fingerprintBatch([
          JSON.stringify({
            tokenIn: plan.tokenIn,
            amountIn: plan.amountIn,
            transactions: plan.transactions
          })
        ])) !== pending.planFingerprint
      ) {
        throw new Error('RHEA Swap NEAR batch changed after Ledger review')
      }
      for (
        let index = pending.signedTransactions.length;
        index < pending.commands.length;
        index += 1
      ) {
        const command = pending.commands[index]
        const signed = await this.options.signer.confirm(
          pending.scope.keyDomainId,
          command.commandId
        )
        if (
          signed.kind !== 'signed-payload' ||
          signed.payload.encoding !== 'base64' ||
          !signed.transactionId
        ) {
          throw new Error(`RHEA Swap NEAR signer returned an invalid transaction at index ${index}`)
        }
        pending = parsePending({
          ...pending,
          signedTransactions: [
            ...pending.signedTransactions,
            { transaction: signed.payload.value, sourceHash: signed.transactionId }
          ]
        })
        await this.options.pending.put(pending)
      }
    }
    if (pending.signedTransactions.length !== pending.commands.length) {
      throw new Error('RHEA Swap NEAR signed transaction batch is incomplete')
    }
    let graph = await persistRheaSwapNativeGraph(this.options.repository, pending, {
      chain: 'near',
      hashes: pending.signedTransactions.map(transaction => transaction.sourceHash)
    })
    for (const [index, signed] of pending.signedTransactions.entries()) {
      const originId = rheaNearOriginSegmentId(pending.graphSuffix, index)
      const current = await this.options.repository.get(graph.root.scope, graph.root.id)
      const origin = current?.segments.find(segment => segment.id === originId)
      if (!current || !origin) throw new Error('RHEA Swap NEAR graph origin was not found')
      graph = current
      if (
        origin.status === 'broadcast' ||
        origin.status === 'confirming' ||
        origin.status === 'final'
      ) {
        if (origin.evidence?.transactionHash !== signed.sourceHash) {
          throw new Error('RHEA Swap NEAR graph has conflicting broadcast evidence')
        }
        continue
      }
      if (origin.status === 'failed') {
        await this.options.pending.delete(quoteHandle)
        throw new NearSwapCommitError(
          'RHEA Swap NEAR transaction failed on chain',
          origin.failure?.code === 'reverted' ? 'reverted' : 'invalid'
        )
      }
      let accepted = false
      let failure: { readonly code: 'invalid' | 'reverted'; readonly message: string } | null = null
      try {
        const result = await this.options.rpc.broadcastSignedTransactionAndWait(signed.transaction)
        assertNearCommitSucceeded(result, signed.sourceHash)
        accepted = true
      } catch (error) {
        if (error instanceof NearSwapCommitError) {
          failure = { code: error.failureCode, message: error.message }
        } else {
          const observed = await this.options.rpc
            .getTransactionStatus(signed.sourceHash, sender)
            .catch(() => null)
          const status = observed?.status
          if (status === 'final' || status === 'executed') {
            accepted = true
          } else if (status === 'failed') {
            failure = {
              code: 'reverted',
              message: 'RHEA Swap NEAR transaction failed on chain'
            }
          } else if (status === 'confirming' && !isRetryableNearBroadcastError(error)) {
            accepted = true
          } else if (!isRetryableNearBroadcastError(error)) {
            failure = {
              code: 'invalid',
              message:
                error instanceof Error && error.message.length > 0
                  ? error.message
                  : 'RHEA Swap NEAR transaction was rejected'
            }
          }
        }
      }
      if (failure) {
        await applyRheaSwapNativeFailure({
          repository: this.options.repository,
          chain: 'near',
          graph,
          originId,
          sourceHash: signed.sourceHash,
          failureCode: failure.code,
          createId: () => this.createId(),
          now: () => this.now()
        })
        await this.options.pending.delete(quoteHandle)
        throw new NearSwapCommitError(failure.message, failure.code)
      }
      if (!accepted) {
        await this.options.scheduleMonitoring().catch(() => {})
        throw new Error(
          `RHEA Swap NEAR transaction ${index + 1} is signed and waiting to broadcast`
        )
      }
      graph = await applyRheaSwapNativeBroadcast({
        repository: this.options.repository,
        chain: 'near',
        graph,
        originId,
        sourceHash: signed.sourceHash,
        createId: () => this.createId(),
        now: () => this.now()
      })
    }
    const sourceHash = pending.signedTransactions[pending.signedTransactions.length - 1].sourceHash
    const submission = await this.options.service.recordTransactionSubmission(
      quoteHandle,
      sourceHash
    )
    return completeRheaSwapExecution(this.options, quoteHandle, { submission, graph })
  }

  async cancel(quoteHandle: string): Promise<void> {
    const pending = await this.options.pending.get(quoteHandle)
    if (!pending || pending.signedTransactions.length > 0) return
    await Promise.all(
      pending.commands.map(command =>
        this.options.signer.cancel(pending.scope.keyDomainId, command.commandId).catch(() => {})
      )
    )
    await this.options.pending.delete(quoteHandle)
    await this.options.service.discard(quoteHandle).catch(() => {})
  }

  recoverSigned(): Promise<number> {
    return recoverRheaSwapExecutions(
      this.options.pending,
      value => value.signedTransactions.length > 0,
      (quoteHandle, fingerprint) => this.confirm(quoteHandle, fingerprint)
    )
  }

  private async requirePending(
    quoteHandle: string,
    fingerprint: string
  ): Promise<PendingNearExecution> {
    const pending = await this.options.pending.get(quoteHandle)
    if (
      !pending ||
      pending.payloadFingerprint !== fingerprint ||
      !/^[0-9a-f]{64}$/.test(fingerprint) ||
      (pending.expiresAt <= this.now() && pending.signedTransactions.length === 0)
    ) {
      throw new Error('RHEA Swap NEAR review is unavailable or expired')
    }
    return pending
  }

  private async publicPrivateMoveDeposit(
    quoteHandle: string,
    sender: string,
    binding: RheaSwapTransactionBinding,
    plan: RheaSwapNearTransactionBatchPlan
  ): Promise<readonly NearTransactionRequest[] | null> {
    const build = await this.options.service.readPreparedBuild(quoteHandle)
    if (
      build.request?.confidentiality !== 'basic' ||
      build.fromChain !== 'near' ||
      build.toChain !== 'near'
    ) {
      return null
    }
    const quote = await this.options.service.readQuoteSecurityContext(quoteHandle)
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
    if (
      !recipient ||
      quote.request.sender !== sender ||
      quote.request.amountIn !== plan.amountIn ||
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
        ? await this.wrapDepositActions(
            sender,
            accepted.depositAddress,
            plan.amountIn,
            native ? undefined : false
          )
        : await this.fungibleDepositActions(
            binding.origin.protocolAssetId,
            sender,
            accepted.depositAddress,
            plan.amountIn
          )
    this.assertDirectDepositActions(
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

  private async wrapDepositActions(
    sender: string,
    depositAddress: string,
    amountRaw: string,
    wrapShortfall: false | undefined
  ): Promise<Readonly<{ receiverId: string; actions: readonly NearIntentsDepositAction[] }>> {
    const [balance, signerRegistered, recipientRegistered] = await Promise.all([
      this.options.rpc.getFungibleTokenBalance(WRAP_NEAR_CONTRACT_ID, sender),
      this.options.rpc.isFungibleTokenAccountRegistered(WRAP_NEAR_CONTRACT_ID, sender),
      this.options.rpc.isTransferRecipientRegistered(WRAP_NEAR_CONTRACT_ID, depositAddress)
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

  private async fungibleDepositActions(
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
      this.options.rpc.getFungibleTokenBalance(contractId, sender),
      this.options.rpc.isTransferRecipientRegistered(contractId, depositAddress)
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

  private assertDirectDepositActions(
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

  private assertBinding(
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

  private async resolveSigningIdentity(requestedSender: string): Promise<{
    context: ActiveNearTransferContext
    sender: string
    publicKey: string
    kind: 'near-transaction' | 'pea-near-transaction'
  }> {
    const loaded = await this.loadSupportedContext()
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
    const executionSource =
      source.kind === 'private-key'
        ? {
            kind: 'private-key' as const,
            chainFamily: source.chainFamily,
            accountIndex: loaded.context.accountIndex
          }
        : source.kind === 'software'
          ? { kind: 'software' as const }
          : { kind: 'hardware' as const }
    let derived: Readonly<{ address: string }> | null = null
    if (
      source.kind !== 'hardware' &&
      supportsNearPrivateExecution(executionSource) &&
      this.options.deriveNearPea
    ) {
      try {
        derived = await this.options.deriveNearPea(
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

  private async loadSupportedContext(): Promise<{
    context: ActiveNearTransferContext
    sender: string
  }> {
    const context = await this.options.loadContext()
    if (
      !context ||
      (context.keyDomainSource.kind === 'hardware' &&
        context.keyDomainSource.vendor !== 'ledger') ||
      context.chainAccount.identity.kind !== 'account-identifier'
    ) {
      throw new Error('RHEA Swap NEAR execution requires an active software or Ledger Account')
    }
    return Object.freeze({
      context,
      sender: parseNearAccountId(context.chainAccount.identity.value, 'RHEA Swap NEAR sender')
    })
  }

  private async nativeNearWrapBatch(
    plan: RheaSwapNearTransactionBatchPlan,
    sender: string,
    transactions: readonly NearWrapTransaction[],
    fullAmount: boolean
  ): Promise<readonly NearWrapTransaction[]> {
    const [balance, registered] = await Promise.all([
      this.options.rpc.getFungibleTokenBalance('wrap.near', sender),
      this.options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender)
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

  private async nearSigningExtraGas(sender: string): Promise<bigint> {
    const context = await this.options.loadContext()
    if (
      !context ||
      context.chainAccount.identity.kind !== 'account-identifier' ||
      context.chainAccount.identity.value !== sender
    ) {
      return 0n
    }
    return nearMlDsaExtraExecutionGas(context.publicKey)
  }

  async readNearDirectNativeHold(quoteHandle: string, senderValue: string): Promise<string> {
    const sender = parseNearAccountId(senderValue, 'RHEA Swap NEAR sender')
    const quote = await this.options.service.readQuoteSecurityContext(quoteHandle)
    if (quote.request.sender !== sender) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    const plan = await this.options.service.readNearTransactionBatchPlan(quoteHandle)
    if (plan.chain !== 'near' || !isNearNativeHoldToken(plan.tokenIn)) {
      throw new Error('RHEA Swap NEAR quote source does not match its asset')
    }
    const transactions = parseNearDAppTransactionBatch([
      {
        transactions: plan.transactions.map(transaction => ({
          ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
          receiverId: transaction.receiverId,
          actions: transaction.actions
        }))
      }
    ])
    await this.options.rpc.assertExpectedChain()
    const [account, registered, gasPriceRaw, costs] = await Promise.all([
      this.options.rpc.getAccount(sender),
      this.options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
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
      extraExecutionGas: await this.nearSigningExtraGas(sender),
      storageReserveYocto: nearAccountStorageReserveYocto(
        BigInt(account.storageUsage),
        BigInt(costs.storageAmountPerByteRaw)
      )
    })
    return hold.toString()
  }

  async readNearDirectNetworkFee(quoteHandle: string, senderValue: string): Promise<string> {
    const sender = parseNearAccountId(senderValue, 'RHEA Swap NEAR sender')
    const quote = await this.options.service.readQuoteSecurityContext(quoteHandle)
    if (quote.request.sender !== sender) {
      throw new Error('RHEA Swap NEAR binding does not match its build')
    }
    const plan = await this.options.service.readNearTransactionBatchPlan(quoteHandle)
    if (plan.chain !== 'near') {
      throw new Error('RHEA Swap NEAR quote source does not match its asset')
    }
    const parsed = parseNearDAppTransactionBatch([
      {
        transactions: plan.transactions.map(transaction => ({
          ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
          receiverId: transaction.receiverId,
          actions: transaction.actions
        }))
      }
    ])
    await this.options.rpc.assertExpectedChain()
    const transactions = isNearNativeHoldToken(plan.tokenIn)
      ? await this.nativeNearWrapBatch(
          plan,
          sender,
          parsed,
          quote.request.tokenIn?.isNative === true
        )
      : parsed
    const [gasPriceRaw, costs] = await Promise.all([
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
    ])
    return nearDirectExpectedFeeYocto(
      transactions,
      gasPriceRaw,
      costs,
      await this.nearSigningExtraGas(sender)
    )
  }

  private requireDirectPending(): RheaSwapPendingStore<PendingNearWrapExchange> {
    const store = this.options.directPending
    if (!store) throw new Error('NEAR wrap exchange is unavailable')
    return store
  }

  private async readWrapAccount(sender: string): Promise<{
    readonly amountRaw: string
    readonly registered: boolean
  }> {
    const [balance, registered] = await Promise.all([
      this.options.rpc.getFungibleTokenBalance('wrap.near', sender),
      this.options.rpc.isFungibleTokenAccountRegistered('wrap.near', sender)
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

  private async buildDirectExchange(
    sender: string,
    kind: PendingNearWrapExchange['kind'],
    amountYocto: bigint
  ): Promise<{
    readonly plan: NearWrapExchangePlan
    readonly requests: readonly NearWrapTransaction[]
  }> {
    await this.options.rpc.assertExpectedChain()
    const account = await this.readWrapAccount(sender)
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
    await this.assertNativeNearBalance(sender, requests)
    return Object.freeze({ plan, requests })
  }

  async prepareDirectExchange(
    senderValue: unknown,
    kindValue: unknown,
    amountValue: unknown
  ): Promise<RheaSwapNearTransactionBatchReview> {
    if (!isDirectWrapKind(kindValue)) throw new Error('NEAR wrap exchange is invalid')
    const amountYocto = BigInt(parseDirectAmount(amountValue))
    const store = this.requireDirectPending()
    const requested = parseNearAccountId(senderValue, 'NEAR wrap sender')
    const identity = await this.resolveSigningIdentity(requested)
    if (identity.sender !== requested) {
      throw new Error('NEAR wrap exchange signer does not match the active account')
    }
    const { plan, requests } = await this.buildDirectExchange(
      identity.sender,
      kindValue,
      amountYocto
    )
    const signed = await this.prepareNearSigningBatch(identity, requests)
    const exchangeId = `near-wrap:${this.createId()}`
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
    try {
      await store.put(pending)
    } catch (error) {
      await this.cancelPreparedCommands(identity, signed.prepared)
      throw error
    }
    return Object.freeze({
      quoteHandle: exchangeId,
      executionId: exchangeId,
      chainId: pending.chainId,
      sender: identity.sender,
      summaries: signed.summaries,
      payloadFingerprint: pending.payloadFingerprint,
      expiresAt: pending.expiresAt,
      networkFeeYocto: signed.networkFeeYocto
    })
  }

  private async persistDirectExchange(
    exchangeId: string,
    pending: PendingNearWrapExchange
  ): Promise<string> {
    const transactionId = nearWrapTransactionId(exchangeId)
    const repository = this.options.repository
    const existing = await repository.get(pending.scope, transactionId)
    let graph: TransactionGraph
    if (existing) {
      if (!nearWrapOriginsMatch(existing, pending)) {
        throw new Error('NEAR wrap exchange conflicts with an existing transaction')
      }
      graph = existing
    } else {
      const created = await writeLocalActivity(
        'create',
        repository,
        nearWrapExchangeGraph(pending, exchangeId, this.now())
      )
      if (created.status === 'id-conflict') {
        throw new Error('NEAR wrap exchange conflicts with an existing transaction')
      }
      graph = created.graph
    }
    for (const [index, signed] of pending.signedTransactions.entries()) {
      graph = await applyNearWrapOriginBroadcast({
        repository,
        graph,
        originId: nearWrapOriginId(exchangeId, index),
        sourceHash: signed.sourceHash,
        createId: () => this.createId(),
        now: () => this.now()
      })
    }
    await this.options.scheduleMonitoring()
    return transactionId
  }

  async confirmDirectExchange(
    exchangeIdValue: unknown,
    fingerprintValue: unknown
  ): Promise<{
    readonly exchangeId: string
    readonly sourceHash: string
    readonly transactionId: string
  }> {
    const exchangeId = readString(exchangeIdValue, 'NEAR wrap exchange', 160)
    if (!/^near-wrap:[0-9A-Za-z:_-]{1,120}$/.test(exchangeId)) {
      throw new Error('NEAR wrap exchange is invalid')
    }
    const fingerprint = readString(fingerprintValue, 'NEAR wrap exchange fingerprint', 64)
    if (this.confirming.has(exchangeId)) {
      throw new Error('NEAR wrap exchange confirmation is already in progress')
    }
    const promise = this.confirmDirectExchangeOnce(exchangeId, fingerprint)
    this.confirming.set(exchangeId, { fingerprint, promise })
    try {
      return await promise
    } finally {
      if (this.confirming.get(exchangeId)?.promise === promise) this.confirming.delete(exchangeId)
    }
  }

  private async confirmDirectExchangeOnce(
    exchangeId: string,
    fingerprint: string
  ): Promise<{
    readonly exchangeId: string
    readonly sourceHash: string
    readonly transactionId: string
  }> {
    const store = this.requireDirectPending()
    const loaded = await store.get(exchangeId)
    if (
      !loaded ||
      loaded.payloadFingerprint !== fingerprint ||
      !/^[0-9a-f]{64}$/.test(fingerprint) ||
      (loaded.expiresAt <= this.now() && loaded.signedTransactions.length === 0)
    ) {
      throw new Error('NEAR wrap exchange review is unavailable or expired')
    }
    let pending = loaded
    const { context, sender } = await this.resolveSigningIdentity(pending.sender)
    if (
      sender !== pending.sender ||
      context.chainAccount.scope.chainId !== pending.chainId ||
      context.chainAccount.scope.keyDomainId !== pending.scope.keyDomainId ||
      context.chainAccount.scope.accountId !== pending.scope.accountId
    ) {
      throw new Error('The active Account changed before NEAR wrap signing')
    }
    const built = await this.buildDirectExchange(sender, pending.kind, BigInt(pending.amountYocto))
    const actionFingerprint = await fingerprintBatch([JSON.stringify(built.plan.actions)])
    if (actionFingerprint !== pending.actionFingerprint) {
      if (pending.signedTransactions.length === 0) {
        await Promise.all(
          pending.commands.map(command =>
            this.options.signer.cancel(pending.scope.keyDomainId, command.commandId).catch(() => {})
          )
        )
        await store.delete(exchangeId)
      }
      throw new Error('NEAR wrap exchange changed. Review again.')
    }
    if (pending.signedTransactions.length < pending.commands.length) {
      for (
        let index = pending.signedTransactions.length;
        index < pending.commands.length;
        index += 1
      ) {
        const command = pending.commands[index]
        if (!command) throw new Error('NEAR wrap exchange signed transaction batch is incomplete')
        const signed = await this.options.signer.confirm(
          pending.scope.keyDomainId,
          command.commandId
        )
        if (
          signed.kind !== 'signed-payload' ||
          signed.payload.encoding !== 'base64' ||
          !signed.transactionId
        ) {
          throw new Error(
            `NEAR wrap exchange signer returned an invalid transaction at index ${index}`
          )
        }
        pending = parseDirectPending({
          ...pending,
          signedTransactions: [
            ...pending.signedTransactions,
            { transaction: signed.payload.value, sourceHash: signed.transactionId }
          ]
        })
        await store.put(pending)
      }
    }
    let accepted = false
    try {
      for (const signed of pending.signedTransactions) {
        try {
          const result = await this.options.rpc.broadcastSignedTransactionAndWait(
            signed.transaction
          )
          assertNearCommitSucceeded(result, signed.sourceHash)
          accepted = true
        } catch (error) {
          if (error instanceof NearSwapCommitError) {
            await store.delete(exchangeId)
            throw error
          }
          const observed = await this.options.rpc
            .getTransactionStatus(signed.sourceHash, sender)
            .catch(() => null)
          const status = observed?.status
          if (status === 'final' || status === 'executed') {
            accepted = true
            continue
          }
          if (status === 'confirming' && !isRetryableNearBroadcastError(error)) {
            accepted = true
            continue
          }
          if (!isRetryableNearBroadcastError(error)) {
            await store.delete(exchangeId)
            throw error
          }
          await this.options.scheduleMonitoring().catch(() => {})
          throw new Error('NEAR wrap exchange is signed and waiting to broadcast')
        }
      }
      const sourceHash =
        pending.signedTransactions[pending.signedTransactions.length - 1]?.sourceHash
      if (!sourceHash) throw new Error('NEAR wrap exchange signed transaction batch is incomplete')
      const transactionId = await this.persistDirectExchange(exchangeId, pending)
      await store.delete(exchangeId)
      return Object.freeze({ exchangeId, sourceHash, transactionId })
    } finally {
      if (accepted) {
        try {
          await this.options.refreshChainBalances?.({
            scope: pending.scope,
            chainIds: [pending.chainId]
          })
        } catch (error) {
          console.error(error)
        }
      }
    }
  }

  async cancelDirectExchange(exchangeIdValue: unknown): Promise<void> {
    const store = this.options.directPending
    if (!store) return
    const exchangeId = readString(exchangeIdValue, 'NEAR wrap exchange', 160)
    const pending = await store.get(exchangeId)
    if (!pending || pending.signedTransactions.length > 0) return
    await Promise.all(
      pending.commands.map(command =>
        this.options.signer.cancel(pending.scope.keyDomainId, command.commandId).catch(() => {})
      )
    )
    await store.delete(exchangeId)
  }

  async readDirectExchangeSpendable(senderValue: unknown, kindValue: unknown): Promise<string> {
    if (!isDirectWrapKind(kindValue)) throw new Error('NEAR wrap exchange is invalid')
    const requested = parseNearAccountId(senderValue, 'NEAR wrap sender')
    const identity = await this.resolveSigningIdentity(requested)
    if (identity.sender !== requested) {
      throw new Error('NEAR wrap exchange signer does not match the active account')
    }
    const account = await this.readWrapAccount(identity.sender)
    if (kindValue === 'direct-unwrap') return account.amountRaw
    const probe = buildNearDirectWrapExchange({
      signerId: identity.sender,
      amountYocto: 1n,
      signerRegistered: account.registered
    })
    const requests = wrapExchangeTransactions(identity.sender, probe)
    const [native, gasPrice, costs] = await Promise.all([
      this.options.rpc.getAccount(identity.sender),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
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
      await this.nearSigningExtraGas(identity.sender)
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

  private async assertNativeNearBalance(
    sender: string,
    requests: readonly NearWrapTransaction[]
  ): Promise<void> {
    const [account, gasPrice, costs] = await Promise.all([
      this.options.rpc.getAccount(sender),
      this.options.rpc.getGasPrice(),
      this.options.rpc.getNativeTransferCostConfig()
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
    const required = nearSwapNativeRequiredYocto(
      requests,
      spot > minimum ? spot : minimum,
      sender,
      costs,
      await this.nearSigningExtraGas(sender)
    )
    if (BigInt(account.amountRaw) < required) {
      throw new Error(formatNearBalanceShortage(account.amountRaw, required.toString()))
    }
  }
}

export function createBackgroundRheaSwapNearCoordinator(
  service: RheaSwapService,
  settings?: ChainEndpointSettings,
  refreshChainBalances?: RheaSwapNearCoordinatorOptions['refreshChainBalances']
): RheaSwapNearCoordinator {
  const network = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
  const storage = new IndexedDbStorageV2Repository()
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const signer = new NearSigner({
    credentials: credentialSession,
    ledger: nearLedgerSigningBridge,
    readAccessKey: readNearFullAccessKey((accountId, publicKey, signal) =>
      rpc.getAccessKey(accountId, publicKey, signal)
    )
  })
  return new RheaSwapNearCoordinator({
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
