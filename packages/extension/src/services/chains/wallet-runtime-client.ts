import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  getTransactionProtocolIntentKind,
  parseTransactionGraph,
  parseTransactionId,
  type TransactionGraph,
  type TransactionId,
  type TransactionProtocolBinding
} from '@/core/transactions/domain'
import { hasExactKeys, isPlainRecord, isRecord } from '@/lib/record'
import { InsufficientBalanceError } from '@/lib/errors'
import { parseOnchainTransferActivityResponse } from '@/services/activity/onchain-transfer-activity'
import type {
  QuoteDepositInput,
  QuoteMaximumInput
} from '@/services/swap/quote-deposit-transfer-client'

export type { QuoteDepositInput, QuoteMaximumInput }

export type WalletRuntimeMessenger = (
  message: Readonly<Record<string, unknown>>
) => Promise<unknown>

export interface TransferReview {
  readonly graph: TransactionGraph
  readonly review: { readonly payloadFingerprint: { readonly digestHex: string } }
}

export type ReviewedTransferClient<
  Client extends { prepareTransfer: unknown; approveTransfer: unknown; rejectTransfer: unknown }
> = Pick<Client, 'prepareTransfer' | 'approveTransfer' | 'rejectTransfer'>

export function reviewedTransfer<
  Build extends unknown[],
  Review extends TransferReview,
  Submission
>(client: {
  readonly prepareTransfer: (...args: Build) => Promise<Review>
  readonly approveTransfer: (id: TransactionId, fingerprint: string) => Promise<Submission>
  readonly rejectTransfer: (id: TransactionId) => Promise<TransactionGraph>
}) {
  return {
    buildTransaction: client.prepareTransfer,
    sendTransaction: (review: Review) =>
      client.approveTransfer(review.graph.root.id, review.review.payloadFingerprint.digestHex),
    reject: client.rejectTransfer,
    async probe<Result>(args: Build, read: (review: Review) => Result, bestEffort = false) {
      const review = await client.prepareTransfer(...args)
      try {
        return read(review)
      } finally {
        const cleanup = client.rejectTransfer(review.graph.root.id)
        await (bestEffort ? cleanup.catch(() => {}) : cleanup)
      }
    }
  }
}

export function assertQuoteDepositAmount(value: string): string {
  if (!/^[1-9][0-9]{0,77}$/.test(value)) {
    throw new Error('Quote deposit amount must be a positive base-unit integer')
  }
  return value
}

export function nearIntentsDepositIntent(input: QuoteDepositInput) {
  if (!input.nearIntentsBinding) {
    throw new Error('This transfer route is unavailable. Get a new quote.')
  }
  return {
    assetId: input.source.asset.asset.id,
    recipient: input.depositAddress,
    amountRaw: input.amountRaw
  }
}

export function maximumProbeIntent(input: QuoteMaximumInput, availableRaw: bigint) {
  return {
    assetId: input.source.asset.asset.id,
    recipient: input.depositAddress,
    amountRaw: input.source.asset.asset.kind === 'native' ? '1' : availableRaw.toString()
  }
}

export function balanceMaximum(
  input: QuoteMaximumInput,
  availableRaw: bigint,
  prepaidFeeRaw: string | undefined,
  displayedFeeRaw: string | undefined,
  reserveRaw = 0n
) {
  if (
    prepaidFeeRaw === undefined ||
    displayedFeeRaw === undefined ||
    !/^(0|[1-9][0-9]*)$/.test(prepaidFeeRaw) ||
    !/^(0|[1-9][0-9]*)$/.test(displayedFeeRaw)
  ) {
    throw new Error('The maximum estimate has no valid network fee')
  }
  const amountRaw =
    input.source.asset.asset.kind === 'native'
      ? availableRaw - BigInt(prepaidFeeRaw) - reserveRaw
      : availableRaw
  if (amountRaw <= 0n)
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: displayedFeeRaw,
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals
  })
}

const transferFingerprintPattern = /^[0-9a-f]{64}$/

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
  chain: 'Bitcoin' | 'EVM' | 'NEAR' | 'Solana',
  ClientError: new (
    code: Code | 'invalid-response' | 'invalid-request',
    message: string
  ) => ClientError,
  errorContract:
    | ((value: unknown) => ClientError)
    | { codes: readonly Code[]; create: (code: Code) => { code: Code; message: string } }
) {
  const routeChain = chain.toUpperCase()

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

  function parseRequestFingerprint(value: string): string {
    return parseClientInput(() => {
      if (!transferFingerprintPattern.test(value)) throw new Error('Invalid fingerprint')
      return value
    })
  }

  function parseReviewFingerprint(value: unknown) {
    const label = `${chain} payload fingerprint`
    const record = readRecord(value, label)
    assertExactKeys(record, ['algorithm', 'digestHex'], label)
    if (
      record.algorithm !== 'sha256' ||
      typeof record.digestHex !== 'string' ||
      !transferFingerprintPattern.test(record.digestHex)
    ) {
      throw new Error(`Invalid ${label}`)
    }
    return Object.freeze({ algorithm: 'sha256' as const, digestHex: record.digestHex })
  }

  function readExternalSigningRequest(value: unknown, transactionId: TransactionId) {
    const label = `${chain} external signing request`
    const record = readRecord(value, label)
    const request = readRecord(record.request, `${chain} external signing payload`)
    assertExactKeys(request, ['encoding', 'value'], `${chain} external signing payload`)
    if (
      record.transactionId !== transactionId ||
      request.encoding !== 'base64' ||
      typeof record.payloadFingerprint !== 'string' ||
      !transferFingerprintPattern.test(record.payloadFingerprint)
    ) {
      throw new Error(`${label} does not match its transaction`)
    }
    return { record, request, payloadFingerprint: record.payloadFingerprint }
  }

  function parseExternalSigningScope(value: unknown) {
    const label = `${chain} external signing scope`
    const scope = readRecord(value, label)
    assertExactKeys(scope, ['keyDomainId', 'accountId'], label)
    return Object.freeze({
      keyDomainId: parseKeyDomainId(scope.keyDomainId),
      accountId: parseAccountId(scope.accountId)
    })
  }

  function assertProtocolSigningGraph(
    graph: TransactionGraph,
    protocol: TransactionProtocolBinding,
    chainId: string
  ): void {
    const sourceTarget =
      protocol.provider === 'near-intents' ? protocol.depositAddress : protocol.sourceTarget
    if (
      graph.root.kind !== getTransactionProtocolIntentKind(protocol) ||
      protocol.origin.chainId !== chainId ||
      graph.root.intent?.recipient?.address !== sourceTarget ||
      graph.segments.length !== 4 ||
      graph.segments.filter(segment => segment.role === 'relay').length !== 1 ||
      graph.segments.filter(segment => segment.role === 'destination').length !== 1 ||
      graph.segments.filter(segment => segment.role === 'refund').length !== 1
    ) {
      throw new Error(`${chain} signing review has an invalid protocol graph`)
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
      !transferFingerprintPattern.test(record.payloadFingerprint)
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
    const send = async <T>(
      message: Readonly<Record<string, unknown>>,
      parse: (result: unknown) => T
    ) => parseRuntimeResult(await sendMessage(message), parse)

    async function sendForTransaction<T>(
      type: string,
      transactionIdValue: TransactionId,
      parse: (result: unknown, transactionId: TransactionId) => T
    ): Promise<T> {
      const transactionId = parseClientInput(() => parseTransactionId(transactionIdValue))
      return send({ type, transactionId }, value => parse(value, transactionId))
    }

    return {
      send,
      bindTransfer<Review, Approval extends TransferSubmission | ExternalSignatureRequired>(
        parseReview: (value: unknown, transactionId: TransactionId) => Review,
        parseApproval: (value: unknown, transactionId: TransactionId) => Approval
      ) {
        return {
          getPendingTransfer: (transactionId: TransactionId) =>
            sendForTransaction(`GET_PENDING_${routeChain}_TRANSFER`, transactionId, (value, id) =>
              value === null ? null : parseReview(value, id)
            ),
          approveTransfer: async (transactionIdValue: TransactionId, fingerprintValue: string) => {
            const transactionId = parseClientInput(() => parseTransactionId(transactionIdValue))
            const payloadFingerprint = parseRequestFingerprint(fingerprintValue)
            return send(
              { type: `APPROVE_${routeChain}_TRANSFER`, transactionId, payloadFingerprint },
              value => parseApproval(value, transactionId)
            )
          },
          rejectTransfer: (transactionId: TransactionId) =>
            sendForTransaction(`REJECT_${routeChain}_TRANSFER`, transactionId, (value, id) => {
              const graph = parseTransactionGraph(value)
              if (graph.root.id !== id) {
                throw new Error(`${chain} rejection does not match its transaction`)
              }
              return graph
            }),
          resumeTransfer: (transactionId: TransactionId) =>
            sendForTransaction(`RESUME_${routeChain}_TRANSFER`, transactionId, parseSubmission)
        }
      },
      bindExternalSigning<Request>(
        parseRequest: (value: unknown, transactionId: TransactionId) => Request,
        parseSignature: (
          value: string
        ) => { signedPsbtBase64: string } | { signatureCborBase64: string }
      ) {
        return {
          getExternalSigningRequest: (transactionId: TransactionId) =>
            sendForTransaction(
              `GET_KEYSTONE_${routeChain}_SIGNING_REQUEST`,
              transactionId,
              parseRequest
            ),
          submitExternalSignature: async (
            transactionIdValue: TransactionId,
            fingerprintValue: string,
            signatureValue: string
          ) => {
            const transactionId = parseClientInput(() => parseTransactionId(transactionIdValue))
            const payloadFingerprint = parseRequestFingerprint(fingerprintValue)
            const signature = parseClientInput(() => parseSignature(signatureValue))
            return send(
              {
                type: `SUBMIT_KEYSTONE_${routeChain}_SIGNATURE`,
                transactionId,
                payloadFingerprint,
                ...signature
              },
              value => parseSubmission(value, transactionId)
            )
          }
        }
      },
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
    parseReviewFingerprint,
    readExternalSigningRequest,
    parseExternalSigningScope,
    assertProtocolSigningGraph,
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
