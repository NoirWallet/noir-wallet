import { readRecord } from '@/lib/record'
import { parseNearAccountId, parseNearBase58 } from '@/core/chains/near'
import { parseChainId } from '@/core/chains/registry'
import { parseSigningSummary, type NearTransactionSummary } from '@/core/keyring/domain'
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

import { parsePreparedNearTransfer, type PreparedNearTransfer } from './near-transfer-preparer'

const STORAGE_KEY_PREFIX = 'near_pending_transfer:'
const REVIEW_GRAPH_STORAGE_KEY_PREFIX = 'near_pending_review_graph:'
const SCHEMA_VERSION = 1 as const
const MAX_PENDING_TRANSFERS = 256
const MAXIMUM_SIGNED_TRANSACTION_BYTES = 4 * 1024 * 1024

export interface AwaitingApprovalNearTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'awaiting-approval'
  readonly prepared: PreparedNearTransfer
  readonly signingSummary: NearTransactionSummary
  readonly signingCommandId: SigningCommandId
  readonly signingExecution?: SigningExecution
  readonly mode?: 'private'
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export interface SignedPendingNearTransfer extends PendingTransferBase<typeof SCHEMA_VERSION> {
  readonly phase: 'signed'
  readonly transactionBase64: string
  readonly transactionHash: string
  readonly signerId: string
  readonly signedAt: number
}

export type PendingNearTransfer = AwaitingApprovalNearTransfer | SignedPendingNearTransfer

function parseCanonicalBase64(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid signed NEAR transaction')
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const decodedBytes = value.length % 4 === 0 ? (value.length / 4) * 3 - padding : -1
  if (
    decodedBytes <= 0 ||
    decodedBytes > MAXIMUM_SIGNED_TRANSACTION_BYTES ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new Error('Invalid signed NEAR transaction')
  }
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw new Error('Invalid signed NEAR transaction')
  }
  if (binary.length !== decodedBytes || btoa(binary) !== value) {
    throw new Error('Invalid signed NEAR transaction')
  }
  return value
}

export function parsePendingNearTransfer(value: unknown): PendingNearTransfer {
  const record = readRecord(value, 'Pending NEAR transfer')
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
        ...(record.mode === 'private' ? ['mode'] : []),
        ...(Object.prototype.hasOwnProperty.call(record, 'signingExecution')
          ? ['signingExecution']
          : []),
        'payloadFingerprint',
        'expiresAt'
      ],
      'Pending NEAR transfer'
    )
    const prepared = parsePreparedNearTransfer(record.prepared)
    const signingExecution: SigningExecution | undefined =
      record.signingExecution === undefined
        ? undefined
        : (() => {
            const execution = readRecord(record.signingExecution, 'NEAR signing execution')
            if (execution.kind === 'internal') {
              assertExactKeys(execution, ['kind'], 'NEAR signing execution')
              return { kind: 'internal' as const }
            }
            assertExactKeys(execution, ['kind', 'request'], 'NEAR signing execution')
            const request = readRecord(execution.request, 'NEAR external signing request')
            assertExactKeys(request, ['encoding', 'value'], 'NEAR external signing request')
            if (execution.kind !== 'external' || request.encoding !== 'base64') {
              throw new Error('Invalid pending NEAR external signing request')
            }
            return {
              kind: 'external' as const,
              request: {
                encoding: 'base64' as const,
                value: parseCanonicalBase64(request.value)
              }
            }
          })()
    if (
      typeof record.payloadFingerprint !== 'string' ||
      !/^[0-9a-f]{64}$/.test(record.payloadFingerprint)
    ) {
      throw new Error('Invalid pending NEAR payload fingerprint')
    }
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'NEAR'),
      phase: 'awaiting-approval',
      prepared,
      signingSummary: parseSigningSummary(record.signingSummary, {
        family: 'near',
        chainId: parseChainId(prepared.chainId).id,
        operation: 'transaction'
      }) as NearTransactionSummary,
      signingCommandId: parseSigningCommandId(
        typeof record.signingCommandId === 'string' ? record.signingCommandId : ''
      ),
      ...(signingExecution === undefined ? {} : { signingExecution }),
      ...(record.mode === 'private' ? { mode: 'private' as const } : {}),
      payloadFingerprint: record.payloadFingerprint,
      expiresAt: readTimestamp(record.expiresAt, 'pending NEAR signing expiry')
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
        'signerId',
        'signedAt'
      ],
      'Pending NEAR transfer'
    )
    return Object.freeze({
      ...parsePendingTransferBase(record, SCHEMA_VERSION, 'NEAR'),
      phase: 'signed',
      transactionBase64: parseCanonicalBase64(record.transactionBase64),
      transactionHash: parseNearBase58(record.transactionHash, 32, 'NEAR transaction hash'),
      signerId: parseNearAccountId(record.signerId, 'NEAR transaction signer account ID'),
      signedAt: readTimestamp(record.signedAt, 'NEAR signing time')
    })
  }
  throw new Error('Invalid pending NEAR transfer phase')
}

export interface NearPendingTransferStore {
  readonly get: (transactionId: TransactionId) => Promise<PendingNearTransfer | null>
  readonly getReviewGraph: (transactionId: TransactionId) => Promise<TransactionGraph | null>
  readonly list: () => Promise<readonly PendingNearTransfer[]>
  readonly clear: () => Promise<number>
  readonly put: (record: PendingNearTransfer, reviewGraph?: TransactionGraph) => Promise<void>
  readonly delete: (transactionId: TransactionId) => Promise<void>
}

export class ChromeSessionNearPendingTransferStore
  extends ChromeSessionPendingTransactionStore<PendingNearTransfer>
  implements NearPendingTransferStore
{
  constructor(storage: SessionStorageArea = chrome.storage.session) {
    super({
      storage,
      recordKeyPrefix: STORAGE_KEY_PREFIX,
      reviewGraphKeyPrefix: REVIEW_GRAPH_STORAGE_KEY_PREFIX,
      parseRecord: parsePendingNearTransfer,
      label: 'NEAR',
      maximumRecords: MAX_PENDING_TRANSFERS
    })
  }
}
