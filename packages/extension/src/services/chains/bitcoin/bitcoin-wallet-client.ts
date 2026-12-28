import { getBitcoinNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { parseDeviceTransfer, type DeviceTransfer } from '@/core/keyring/protocol/device-transfer'
import {
  BITCOIN_WALLET_RUNTIME_ERROR_CODES,
  createBitcoinWalletRuntimeError,
  type BitcoinWalletRuntimeErrorCode,
  type BitcoinSupportedAddressType
} from '@/core/chains/bitcoin'
import { parseChainId } from '@/core/chains/registry'
import { parseSigningSummary, type SigningSummary } from '@/core/keyring/domain'
import {
  parseTransactionGraph,
  parseNetworkFeeTier,
  type TransactionGraph,
  type TransactionId,
  type NearIntentsTransactionBinding,
  type NetworkFeeTier
} from '@/core/transactions/domain'
import {
  parseBitcoinAddress,
  parseBitcoinAddressType,
  parseBitcoinPublicKey,
  parseBitcoinTransferIntent
} from '@/infrastructure/chains/bitcoin'
import type { OnchainTransferActivity } from '@/services/activity/onchain-transfer-activity'
import {
  createWalletRuntimeClient,
  parseCanonicalBase64,
  parseSigningExpiry,
  sendWalletRuntimeMessage,
  type ExternalSignatureRequired,
  type TransferSubmission,
  type WalletRuntimeMessenger
} from '../wallet-runtime-client'
import type { BitcoinTransferIntent } from '@/core/chains/bitcoin/runtime-contract'

export type BitcoinWalletClientErrorCode = BitcoinWalletRuntimeErrorCode | 'invalid-response'

export class BitcoinWalletClientError extends Error {
  readonly code: BitcoinWalletClientErrorCode

  constructor(code: BitcoinWalletClientErrorCode, message: string) {
    super(message)
    this.name = 'BitcoinWalletClientError'
    this.code = code
  }
}

export interface BitcoinTransferReview {
  readonly graph: TransactionGraph
  readonly review: {
    readonly chainId: string
    readonly operation: 'transaction'
    readonly summary: SigningSummary
    readonly payloadFingerprint: {
      readonly algorithm: 'sha256'
      readonly digestHex: string
    }
    readonly expiresAt: number
  }
}

export type BitcoinTransferSubmission = TransferSubmission

export type BitcoinExternalSignatureRequired = ExternalSignatureRequired

export interface BitcoinExternalSigningRequest extends DeviceTransfer<'bitcoin'> {
  readonly transactionId: TransactionId
  readonly scope: { readonly keyDomainId: string; readonly accountId: string }
  readonly chainId: string
  readonly summary: SigningSummary
  readonly request: { readonly encoding: 'base64'; readonly value: string }
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export type BitcoinTransferApprovalResult =
  | BitcoinTransferSubmission
  | BitcoinExternalSignatureRequired

export interface BitcoinTransferPrepareOptions {
  readonly nearIntentsBinding?: NearIntentsTransactionBinding
  readonly rheaSwapBinding?: import('@/core/transactions/domain').RheaSwapTransactionBinding
  readonly feeTier?: NetworkFeeTier
  readonly bitcoinAddressType?: BitcoinSupportedAddressType
}

export interface BitcoinWalletIdentity {
  readonly chainId: string
  readonly address: string
  readonly publicKey: string
  readonly addressType: BitcoinSupportedAddressType
}

export interface BitcoinWalletClient {
  readonly getActiveIdentity: () => Promise<BitcoinWalletIdentity>
  readonly prepareTransfer: (
    intent: BitcoinTransferIntent,
    options?: BitcoinTransferPrepareOptions
  ) => Promise<BitcoinTransferReview>
  readonly getPendingTransfer: (
    transactionId: TransactionId
  ) => Promise<BitcoinTransferReview | null>
  readonly approveTransfer: (
    transactionId: TransactionId,
    payloadFingerprint: string
  ) => Promise<BitcoinTransferApprovalResult>
  readonly rejectTransfer: (transactionId: TransactionId) => Promise<TransactionGraph>
  readonly getExternalSigningRequest: (
    transactionId: TransactionId
  ) => Promise<BitcoinExternalSigningRequest | null>
  readonly submitExternalSignature: (
    transactionId: TransactionId,
    payloadFingerprint: string,
    signedPsbtBase64: string
  ) => Promise<BitcoinTransferSubmission>
  readonly resumeTransfer: (transactionId: TransactionId) => Promise<BitcoinTransferSubmission>
  readonly getTransferActivity: (graph: TransactionGraph) => Promise<OnchainTransferActivity | null>
}

export type BitcoinRuntimeMessenger = WalletRuntimeMessenger

const chainId = parseChainId(getBitcoinNetworkConfig(DEFAULT_NETWORK).chainId).id
const MAXIMUM_PSBT_BASE64_LENGTH = 2 * 1024 * 1024
const {
  readRecord,
  assertExactKeys,
  parseClientInput,
  parseReviewFingerprint,
  readExternalSigningRequest,
  parseExternalSigningScope,
  assertProtocolSigningGraph,
  parseApprovalResult,
  bindMessenger
} = createWalletRuntimeClient('Bitcoin', BitcoinWalletClientError, {
  codes: BITCOIN_WALLET_RUNTIME_ERROR_CODES,
  create: createBitcoinWalletRuntimeError
})

function assertGraphTransactionId(graph: TransactionGraph, expected: TransactionId): void {
  if (graph.root.id !== expected) {
    throw new Error('Bitcoin transaction response does not match the request')
  }
}

function assertGraphTransferIntent(graph: TransactionGraph, expected: BitcoinTransferIntent): void {
  const intent = graph.root.intent
  const isSelfTransfer =
    intent?.sender?.chainId === chainId && intent.sender.address === expected.recipient
  if (
    intent?.direction !== (isSelfTransfer ? 'self' : 'outgoing') ||
    intent.primaryAmount?.assetId !== `${chainId}/slip44:0` ||
    intent.recipient?.chainId !== chainId ||
    intent.recipient.address !== expected.recipient ||
    (expected.amount.mode === 'exact' &&
      intent.primaryAmount.amountRaw !== expected.amount.valueSats)
  ) {
    throw new Error('Bitcoin transfer response does not match the requested intent')
  }
}

function assertGraphSigningContext(graph: TransactionGraph): void {
  const originSegments = graph.segments.filter(
    segment =>
      segment.role === 'origin' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId
  )
  if (originSegments.length !== 1 || graph.root.intent?.sender?.chainId !== chainId) {
    throw new Error('Bitcoin signing review does not match its transaction graph')
  }
  const protocol = graph.root.intent.protocol
  if (protocol === undefined) {
    if (graph.root.kind !== 'transfer' || graph.segments.length !== 1) {
      throw new Error('Bitcoin signing review has an invalid transfer graph')
    }
    return
  }
  assertProtocolSigningGraph(graph, protocol, chainId)
}

function parseTransferReview(
  value: unknown,
  expectedTransactionId?: TransactionId,
  expectedIntent?: BitcoinTransferIntent
): BitcoinTransferReview {
  const record = readRecord(value, 'Bitcoin transfer review')
  assertExactKeys(record, ['graph', 'review'], 'Bitcoin transfer review')
  const graph = parseTransactionGraph(record.graph)
  if (graph.root.status !== 'prepared') {
    throw new Error('Bitcoin transfer review requires a prepared transaction')
  }
  if (expectedTransactionId) assertGraphTransactionId(graph, expectedTransactionId)
  if (expectedIntent) assertGraphTransferIntent(graph, expectedIntent)
  const review = readRecord(record.review, 'Bitcoin signing review')
  assertExactKeys(
    review,
    ['chainId', 'operation', 'summary', 'payloadFingerprint', 'expiresAt'],
    'Bitcoin signing review'
  )
  if (review.chainId !== chainId || review.operation !== 'transaction') {
    throw new Error('Invalid Bitcoin signing context')
  }
  const payloadFingerprint = parseReviewFingerprint(review.payloadFingerprint)
  const summary = parseSigningSummary(review.summary, {
    family: 'bitcoin',
    chainId,
    operation: 'transaction'
  })
  assertGraphSigningContext(graph)
  return Object.freeze({
    graph,
    review: Object.freeze({
      chainId,
      operation: 'transaction' as const,
      summary,
      payloadFingerprint,
      expiresAt: parseSigningExpiry(review.expiresAt, 'Bitcoin')
    })
  })
}

function parseExternalSigningRequest(
  value: unknown,
  expectedTransactionId: TransactionId
): BitcoinExternalSigningRequest | null {
  if (value === null) return null
  const { record, request, payloadFingerprint } = readExternalSigningRequest(
    value,
    expectedTransactionId
  )
  if (record.chainId !== chainId) {
    throw new Error('Bitcoin external signing request has an invalid chain')
  }
  const scope = parseExternalSigningScope(record.scope)
  const summary = parseSigningSummary(record.summary, {
    family: 'bitcoin',
    chainId,
    operation: 'transaction'
  })
  const bytes = parseCanonicalBase64(
    request.value,
    'Bitcoin PSBT signing payload',
    MAXIMUM_PSBT_BASE64_LENGTH
  )
  return Object.freeze({
    ...parseDeviceTransfer('bitcoin', record, chainId, bytes),
    transactionId: expectedTransactionId,
    scope,
    chainId,
    summary,
    request: Object.freeze({
      encoding: 'base64' as const,
      value: bytes
    }),
    payloadFingerprint,
    expiresAt: parseSigningExpiry(record.expiresAt, 'Bitcoin')
  })
}

function parseWalletIdentity(value: unknown): BitcoinWalletIdentity {
  const record = readRecord(value, 'Bitcoin wallet identity')
  assertExactKeys(
    record,
    ['chainId', 'address', 'publicKey', 'addressType'],
    'Bitcoin wallet identity'
  )
  if (record.chainId !== chainId) {
    throw new Error('Bitcoin wallet identity belongs to another chain')
  }
  const addressType = parseBitcoinAddressType(record.addressType)
  return Object.freeze({
    chainId,
    address: parseBitcoinAddress(record.address, chainId, addressType),
    publicKey: parseBitcoinPublicKey(record.publicKey),
    addressType
  })
}

export function createBitcoinWalletClient(
  sendMessage: BitcoinRuntimeMessenger
): BitcoinWalletClient {
  const { send, getTransferActivity, bindTransfer, bindExternalSigning } = bindMessenger(
    sendMessage,
    {
      type: 'GET_BITCOIN_ACTIVITY',
      errors: 'runtime'
    }
  )

  return Object.freeze({
    getActiveIdentity: () => send({ type: 'GET_BITCOIN_WALLET_IDENTITY' }, parseWalletIdentity),
    prepareTransfer: async (
      intent: BitcoinTransferIntent,
      options?: BitcoinTransferPrepareOptions
    ) => {
      const parsedIntent = parseClientInput(() => parseBitcoinTransferIntent(intent, chainId))
      const feeTier =
        options?.feeTier === undefined
          ? undefined
          : parseClientInput(() => parseNetworkFeeTier(options.feeTier))
      const bitcoinAddressType =
        options?.bitcoinAddressType === undefined
          ? undefined
          : parseClientInput(() => parseBitcoinAddressType(options.bitcoinAddressType))
      return send(
        {
          type: 'PREPARE_BITCOIN_TRANSFER',
          intent: parsedIntent,
          ...(options?.nearIntentsBinding === undefined
            ? {}
            : { nearIntentsBinding: options.nearIntentsBinding }),
          ...(options?.rheaSwapBinding === undefined
            ? {}
            : { rheaSwapBinding: options.rheaSwapBinding }),
          ...(feeTier === undefined ? {} : { feeTier }),
          ...(bitcoinAddressType === undefined ? {} : { bitcoinAddressType })
        },
        value => parseTransferReview(value, undefined, parsedIntent)
      )
    },
    ...bindTransfer(parseTransferReview, parseApprovalResult),
    ...bindExternalSigning(parseExternalSigningRequest, value => ({
      signedPsbtBase64: parseCanonicalBase64(
        value,
        'signed Bitcoin PSBT',
        MAXIMUM_PSBT_BASE64_LENGTH
      )
    })),
    getTransferActivity
  })
}

export const bitcoinWalletClient = createBitcoinWalletClient(sendWalletRuntimeMessage)
