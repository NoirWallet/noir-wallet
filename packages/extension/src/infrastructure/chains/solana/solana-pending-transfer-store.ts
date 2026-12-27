import { readRecord } from '@/lib/record'
import { parseChainId } from '@/core/chains/registry'
import { parseSigningSummary, type SolanaTransactionSummary } from '@/core/keyring/domain'
import {
  parseSigningCommandId,
  type SigningCommandId,
  type SigningExecution
} from '@/core/keyring/ports'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  assertPendingTransferKeys as assertExactKeys,
  ChromeSessionPendingTransactionStore,
  parsePendingTransferBase,
  readPendingTransferTimestamp as readTimestamp,
  type PendingTransferBase,
  type SessionStorageArea
} from '../pending-transaction-store'
import {
  parsePreparedSolanaTransfer,
  type PreparedSolanaTransfer
} from './solana-transfer-preparer'
import { parseSignedSolanaTransaction } from './solana-signed-transaction'

const STORAGE_KEY_PREFIX = 'solana_pending_transfer:'
const REVIEW_GRAPH_STORAGE_KEY_PREFIX = 'solana_pending_review_graph:'
const SCHEMA_VERSION = 1 as const
const MAX_PENDING_TRANSFERS = 256

export interface AwaitingApprovalSolanaTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'awaiting-approval'
  readonly prepared: PreparedSolanaTransfer
  readonly signingSummary: SolanaTransactionSummary
  readonly signingCommandId: SigningCommandId
  readonly signingExecution?: SigningExecution
  readonly accountIndex?: number
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface SignedPendingSolanaTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'signed'
  readonly transactionBase64: string
  readonly transactionHash: string
  readonly messageBase64: string
  readonly lastValidBlockHeight: number
  readonly signedAt: number
}

export type PendingSolanaTransfer = AwaitingApprovalSolanaTransfer | SignedPendingSolanaTransfer

export function parsePendingSolanaTransfer(value: unknown): PendingSolanaTransfer {
  const record = readRecord(value, 'Pending Solana transfer')
  if (record.phase === 'awaiting-approval') {
    assertExactKeys(
      record,
      [
        'schemaVersion',
        'phase',
        'transactionId',
        'segmentId',
        'scope',
        'prepared',
        'signingSummary',
        'signingCommandId',
        ...(Object.prototype.hasOwnProperty.call(record, 'signingExecution')
          ? ['signingExecution']
          : []),
        ...(Object.prototype.hasOwnProperty.call(record, 'accountIndex') ? ['accountIndex'] : []),
        'payloadFingerprint',
        'expiresAt'
      ],
      'Pending Solana transfer'
    )
    const prepared = parsePreparedSolanaTransfer(record.prepared)
    if (
      record.accountIndex !== undefined &&
      (!Number.isSafeInteger(record.accountIndex) ||
        (record.accountIndex as number) < 0 ||
        (record.accountIndex as number) > 0x7fffffff)
    ) {
      throw new Error('Invalid pending Solana account index')
    }
    const signingExecution: SigningExecution | undefined =
      record.signingExecution === undefined
        ? undefined
        : (() => {
            const execution = readRecord(record.signingExecution, 'Solana signing execution')
            if (execution.kind === 'internal') {
              assertExactKeys(execution, ['kind'], 'Solana signing execution')
              return { kind: 'internal' as const }
            }
            assertExactKeys(execution, ['kind', 'request'], 'Solana signing execution')
            const request = readRecord(execution.request, 'Solana external signing request')
            assertExactKeys(request, ['encoding', 'value'], 'Solana external signing request')
            if (
              execution.kind !== 'external' ||
              request.encoding !== 'base64' ||
              request.value !== prepared.transactionBase64
            ) {
              throw new Error('Invalid pending Solana external signing request')
            }
            return {
              kind: 'external' as const,
              request: { encoding: 'base64' as const, value: prepared.transactionBase64 }
            }
          })()
    if (
      typeof record.payloadFingerprint !== 'string' ||
      !/^[0-9a-f]{64}$/.test(record.payloadFingerprint)
    ) {
      throw new Error('Invalid pending Solana payload fingerprint')
    }
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'Solana'),
      phase: 'awaiting-approval',
      prepared,
      signingSummary: parseSigningSummary(record.signingSummary, {
        family: 'solana',
        chainId: parseChainId(prepared.chainId).id,
        operation: 'transaction'
      }) as SolanaTransactionSummary,
      signingCommandId: parseSigningCommandId(
        typeof record.signingCommandId === 'string' ? record.signingCommandId : ''
      ),
      ...(signingExecution === undefined ? {} : { signingExecution }),
      ...(record.accountIndex === undefined ? {} : { accountIndex: record.accountIndex as number }),
      payloadFingerprint: record.payloadFingerprint,
      expiresAt: readTimestamp(record.expiresAt, 'pending Solana signing expiry')
    })
  }
  if (record.phase === 'signed') {
    assertExactKeys(
      record,
      [
        'schemaVersion',
        'phase',
        'transactionId',
        'segmentId',
        'scope',
        'transactionBase64',
        'transactionHash',
        'messageBase64',
        'lastValidBlockHeight',
        'signedAt'
      ],
      'Pending Solana transfer'
    )
    const signed = parseSignedSolanaTransaction(record.transactionBase64, record.transactionHash)
    if (
      record.messageBase64 !== signed.messageBase64 ||
      !Number.isSafeInteger(record.lastValidBlockHeight) ||
      (record.lastValidBlockHeight as number) <= 0
    ) {
      throw new Error('Invalid signed pending Solana transaction metadata')
    }
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'Solana'),
      phase: 'signed',
      ...signed,
      lastValidBlockHeight: record.lastValidBlockHeight as number,
      signedAt: readTimestamp(record.signedAt, 'Solana signing time')
    })
  }
  throw new Error('Invalid pending Solana transfer phase')
}

export interface SolanaPendingTransferStore {
  readonly get: (transactionId: TransactionId) => Promise<PendingSolanaTransfer | null>
  readonly getReviewGraph: (transactionId: TransactionId) => Promise<TransactionGraph | null>
  readonly list: () => Promise<readonly PendingSolanaTransfer[]>
  readonly clear: () => Promise<number>
  readonly put: (record: PendingSolanaTransfer, reviewGraph?: TransactionGraph) => Promise<void>
  readonly delete: (transactionId: TransactionId) => Promise<void>
}

export class ChromeSessionSolanaPendingTransferStore
  extends ChromeSessionPendingTransactionStore<PendingSolanaTransfer>
  implements SolanaPendingTransferStore
{
  constructor(storage: SessionStorageArea = chrome.storage.session) {
    super({
      storage,
      recordKeyPrefix: STORAGE_KEY_PREFIX,
      reviewGraphKeyPrefix: REVIEW_GRAPH_STORAGE_KEY_PREFIX,
      parseRecord: parsePendingSolanaTransfer,
      label: 'Solana',
      maximumRecords: MAX_PENDING_TRANSFERS
    })
  }
}
