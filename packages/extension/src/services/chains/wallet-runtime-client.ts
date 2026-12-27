import {
  parseTransactionGraph,
  type TransactionGraph,
  type TransactionId
} from '@/core/transactions/domain'
import { hasExactKeys, isPlainRecord, isRecord } from '@/lib/record'
import { parseOnchainTransferActivityResponse } from '@/services/activity/onchain-transfer-activity'

export type WalletRuntimeMessenger = (
  message: Readonly<Record<string, unknown>>
) => Promise<unknown>

export interface TransferSubmission {
  readonly status: 'broadcast' | 'signed-pending-broadcast'
  readonly graph: TransactionGraph
}

export interface ExternalSignatureRequired {
  readonly status: 'external-signature-required'
  readonly graph: TransactionGraph
  readonly transactionId: TransactionId
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export const sendWalletRuntimeMessage: WalletRuntimeMessenger = message =>
  chrome.runtime.sendMessage(message)

export function createWalletRuntimeClient<Code extends string, ClientError extends Error>(
  chain: string,
  ClientError: new (
    code: Code | 'invalid-response' | 'invalid-request',
    message: string
  ) => ClientError,
  errorContract:
    | ((value: unknown) => ClientError)
    | { codes: readonly Code[]; create: (code: Code) => { code: Code; message: string } }
) {
  function readRecord(value: unknown, label: string): Record<string, unknown> {
    if (!isRecord(value)) throw new ClientError('invalid-response', `${label} must be an object`)
    if (!isPlainRecord(value)) {
      throw new ClientError('invalid-response', `${label} must be a plain object`)
    }
    return value
  }

  function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
    if (!hasExactKeys(value, keys)) {
      throw new ClientError('invalid-response', `${label} has invalid fields`)
    }
  }

  function parseRuntimeError(value: unknown): ClientError {
    if (typeof errorContract === 'function') return errorContract(value)
    const record = readRecord(value, `${chain} runtime error`)
    assertExactKeys(record, ['code', 'message'], `${chain} runtime error`)
    if (
      typeof record.code !== 'string' ||
      !errorContract.codes.includes(record.code as Code) ||
      typeof record.message !== 'string'
    ) {
      throw new ClientError('invalid-response', `Invalid ${chain} runtime error`)
    }
    const canonical = errorContract.create(record.code as Code)
    if (record.message !== canonical.message) {
      throw new ClientError('invalid-response', `Invalid ${chain} runtime error`)
    }
    return new ClientError(canonical.code, canonical.message)
  }

  function throwRuntimeError(response: Record<string, unknown>, label: string): void {
    if (Object.prototype.hasOwnProperty.call(response, 'error')) {
      assertExactKeys(response, ['error'], label)
      throw parseRuntimeError(response.error)
    }
  }

  function parseRuntimeResult<T>(value: unknown, parseResult: (result: unknown) => T): T {
    const response = readRecord(value, `${chain} runtime response`)
    throwRuntimeError(response, `${chain} runtime error response`)
    assertExactKeys(response, ['result'], `${chain} runtime result response`)
    try {
      return parseResult(response.result)
    } catch (error) {
      if (error instanceof ClientError) throw error
      throw new ClientError('invalid-response', `Invalid ${chain} runtime result`)
    }
  }

  function parseClientInput<T>(parse: () => T): T {
    try {
      return parse()
    } catch (error) {
      if (error instanceof ClientError) throw error
      throw new ClientError('invalid-request', `The ${chain} wallet request is invalid`)
    }
  }

  function parseSubmission(value: unknown, transactionId: TransactionId): TransferSubmission {
    const label = `${chain} transfer submission`
    const record = readRecord(value, label)
    assertExactKeys(record, ['status', 'graph'], label)
    if (record.status !== 'broadcast' && record.status !== 'signed-pending-broadcast') {
      throw new Error(`Invalid ${label} status`)
    }
    const graph = parseTransactionGraph(record.graph)
    const expectedStatus = record.status === 'broadcast' ? 'broadcast' : 'signed'
    if (graph.root.id !== transactionId || graph.root.status !== expectedStatus) {
      throw new Error(`${label} does not match its transaction`)
    }
    return Object.freeze({ status: record.status, graph })
  }

  function parseApprovalResult(
    value: unknown,
    transactionId: TransactionId
  ): TransferSubmission | ExternalSignatureRequired {
    const record = readRecord(value, `${chain} transfer approval result`)
    if (record.status !== 'external-signature-required') {
      return parseSubmission(value, transactionId)
    }
    assertExactKeys(
      record,
      ['status', 'graph', 'transactionId', 'payloadFingerprint', 'expiresAt'],
      `${chain} external signing handoff`
    )
    const graph = parseTransactionGraph(record.graph)
    if (
      graph.root.id !== transactionId ||
      graph.root.status !== 'approved' ||
      record.transactionId !== transactionId ||
      typeof record.payloadFingerprint !== 'string' ||
      !/^[0-9a-f]{64}$/.test(record.payloadFingerprint)
    ) {
      throw new Error(`${chain} external signing handoff does not match its transaction`)
    }
    return Object.freeze({
      status: 'external-signature-required',
      graph,
      transactionId,
      payloadFingerprint: record.payloadFingerprint,
      expiresAt: parseSigningExpiry(record.expiresAt, chain)
    })
  }

  function bindMessenger(
    sendMessage: WalletRuntimeMessenger,
    activity: { type: 'GET_ACTIVITY' | 'GET_BITCOIN_ACTIVITY'; errors: 'runtime' | 'activity' }
  ) {
    return {
      send: async <T>(message: Readonly<Record<string, unknown>>, parse: (result: unknown) => T) =>
        parseRuntimeResult(await sendMessage(message), parse),
      getTransferActivity: async (graphValue: TransactionGraph) => {
        const graph = parseClientInput(() => parseTransactionGraph(graphValue))
        let response = await sendMessage({ type: activity.type, action: 'read' })
        if (activity.errors === 'runtime') {
          const envelope = readRecord(response, 'Activity response')
          throwRuntimeError(envelope, 'Activity error response')
          response = envelope
        }
        try {
          return parseOnchainTransferActivityResponse(response, graph)
        } catch {
          throw new ClientError('invalid-response', `Invalid ${chain} ${activity.errors} result`)
        }
      }
    }
  }

  return {
    readRecord,
    assertExactKeys,
    parseRuntimeResult,
    parseClientInput,
    parseSubmission,
    parseApprovalResult,
    bindMessenger
  }
}

export function parseSigningExpiry(value: unknown, chain: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Invalid ${chain} signing expiry`)
  }
  return value as number
}

export function parseCanonicalBase64(value: unknown, label: string, maxLength: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}
