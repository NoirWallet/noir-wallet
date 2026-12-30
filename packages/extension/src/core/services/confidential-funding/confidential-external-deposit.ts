import type { FeeQuote, QuotedFeeEstimate } from '@/config/fee'
import { NO_SWAP_ROUTE_NOTICE } from '../rhea-swap/rhea-swap-error'
import type { Network } from '@/types'
import {
  assertConfidentialQuoteBinding,
  assertFlexibleExternalDepositQuoteBinding,
  type ConfidentialQuote,
  type ConfidentialQuoteBinding
} from './confidential-funding-model'
import { parseAccountId } from '@/core/accounts/domain'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  parseTransactionGraph,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionGraph
} from '@/core/transactions/domain'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import { readNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'

export interface ExternalShieldDeposit {
  readonly schemaVersion: 1
  readonly depositId: string
  readonly transactionId: string
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly source: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    amountRaw: string
  }>
  readonly destinationAssetId: string
  // Only when the deposit lands in Shield as another asset, such as BNB arriving as ZEC.
  readonly destinationProtocolAssetId?: string
  readonly sourceSymbol: string
  readonly sourceDecimals: number
  readonly signerId: string
  readonly depositAddress: string
  readonly depositMemo?: string
  readonly refundAddress: string
  readonly amountRaw: string
  readonly amountMode?: 'minimum'
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly settledOutputRaw?: string
  readonly depositedAmountRaw?: string
  readonly refundTransactionHash?: string
  readonly fundingObservedAt?: number
  /** Transparent ZEC payment already broadcast to the deposit address. */
  readonly originTxHash?: string
  readonly providerStatus?: string
  readonly balanceRefreshedAt?: number
  readonly slippageBps: number
  readonly expiresAt: number
  readonly phase: 'awaiting-payment' | 'processing' | 'ready' | 'refunded' | 'failed'
  readonly errorStatus?: string
  readonly requestId?: string
  readonly dappSiteFingerprint?: string
  readonly quote: ConfidentialQuote
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateExternalShieldDepositInput {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly source: Omit<ExternalShieldDeposit['source'], 'amountRaw'> &
    Readonly<{ amountRaw?: string }>
  readonly refundAddress: string
  // Lands in Shield as this asset instead of the source asset. Needs an exact amount.
  readonly destination?: Readonly<{ assetId: string; protocolAssetId: string }>
  readonly slippageBps?: number
  readonly requestId?: string
}

export type ExternalShieldDepositScope = Pick<
  ExternalShieldDeposit,
  'network' | 'keyDomainId' | 'accountId'
>

export function matchesExternalShieldDepositRequest(
  record: ExternalShieldDeposit,
  scope: ExternalShieldDepositScope,
  requestId: string,
  dappSiteFingerprint: string | undefined
): boolean {
  return (
    record.dappSiteFingerprint === dappSiteFingerprint &&
    record.network === scope.network &&
    record.keyDomainId === scope.keyDomainId &&
    record.accountId === scope.accountId &&
    record.requestId === requestId
  )
}

export function externalShieldDepositQuoteRoute(input: {
  readonly protocolAssetId: string
  readonly destinationProtocolAssetId?: string
  readonly signerId: string
  readonly refundAddress: string
  readonly slippageBps: number
}) {
  return {
    originAsset: input.protocolAssetId,
    destinationAsset: input.destinationProtocolAssetId ?? input.protocolAssetId,
    signerId: input.signerId,
    refundTo: input.refundAddress,
    recipient: input.signerId,
    depositType: 'ORIGIN_CHAIN',
    refundType: 'ORIGIN_CHAIN',
    recipientType: 'CONFIDENTIAL_INTENTS',
    slippageBps: input.slippageBps
  } satisfies Omit<ConfidentialQuoteBinding, 'amountRaw'>
}

export function bindExternalShieldDepositQuote(input: {
  readonly quote: ConfidentialQuote
  readonly route: ReturnType<typeof externalShieldDepositQuoteRoute>
  readonly requestedAmountRaw?: string
  readonly isZcash: boolean
  readonly now: number
}): { amountRaw: string; expiresAt: number } {
  const { quote, route, requestedAmountRaw, isZcash, now } = input
  const amountRaw = requestedAmountRaw ?? quote.quote.amountIn
  const binding = { ...route, amountRaw }
  if (requestedAmountRaw === undefined) {
    assertFlexibleExternalDepositQuoteBinding(quote, binding, now)
  } else {
    assertConfidentialQuoteBinding(quote, binding, now)
  }
  if (isZcash && quote.quoteRequest.refundTo !== route.refundTo) {
    throw new Error('External Shield quote changed its Zcash refund address')
  }
  return { amountRaw, expiresAt: Date.parse(quote.quote.deadline) }
}

export function shieldZcashDepositPaymentBinding(record: ExternalShieldDeposit) {
  return {
    depositId: record.depositId,
    network: record.network,
    keyDomainId: record.keyDomainId,
    accountId: record.accountId,
    requestId: record.requestId,
    dappSiteFingerprint: record.dappSiteFingerprint,
    depositAddress: record.depositAddress,
    refundAddress: record.refundAddress,
    amountRaw: record.amountRaw,
    expectedOutputRaw: record.expectedOutputRaw,
    minimumOutputRaw: record.minimumOutputRaw,
    expiresAt: record.expiresAt
  }
}

export type ReviewedShieldZcashDeposit = Readonly<
  ReturnType<typeof shieldZcashDepositPaymentBinding> &
    ReturnType<typeof bindShieldZcashDepositFee> & { accountIndex: number }
>

export function assertReviewedShieldZcashDeposit(
  record: ExternalShieldDeposit,
  payment: ReviewedShieldZcashDeposit
): void {
  const reviewed: Readonly<Record<string, string | number | undefined>> = payment
  const binding = shieldZcashDepositPaymentBinding(record)
  if (Object.entries(binding).some(([key, value]) => reviewed[key] !== value)) {
    throw new Error('External Shield deposit is unavailable')
  }
}

export function isExternalShieldDepositAwaitingSubmission(record: ExternalShieldDeposit): boolean {
  return record.phase === 'awaiting-payment' && !record.originTxHash
}

export function assertExternalShieldDepositQuoteFresh(
  record: ExternalShieldDeposit,
  now: number
): void {
  if (isExternalShieldDepositExpired(record, now)) {
    throw new Error('External Shield deposit quote has expired; create a new request')
  }
}

export function bindShieldZcashDepositFee(input: {
  readonly expiresAt: number
  readonly feeQuote: FeeQuote
  readonly estimate: QuotedFeeEstimate
  readonly marginalFeeZats: number
}) {
  const { expiresAt, feeQuote, estimate, marginalFeeZats } = input
  if (
    estimate.feeQuote.id !== feeQuote.id ||
    estimate.marginalFeeZats !== String(marginalFeeZats) ||
    !/^[1-9]\d{0,19}$/.test(estimate.feeZats)
  ) {
    throw new ZcashFeeQuoteExpiredError()
  }
  return {
    feeZats: estimate.feeZats,
    marginalFeeZats,
    feeQuoteId: feeQuote.id,
    submissionDeadline: Math.min(expiresAt, feeQuote.expiresAt, estimate.feeQuote.expiresAt)
  }
}

export function assertShieldZcashDepositDeadline(deadline: number, now = Date.now()): void {
  if (!Number.isSafeInteger(deadline) || deadline <= now) throw new ZcashFeeQuoteExpiredError()
}

export type ExternalShieldDepositFailureStage =
  | 'request'
  | 'account'
  | 'quote'
  | 'authorization'
  | 'storage'

export class ExternalShieldDepositError extends Error {
  constructor(
    readonly stage: ExternalShieldDepositFailureStage,
    readonly cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : 'Receiving address unavailable')
    this.name = 'ExternalShieldDepositError'
  }
}

export function externalShieldDepositFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message === 'Wallet is locked' || message === 'Credential is not unlocked')
    return 'Unlock your wallet, then try again.'
  if (
    message === 'External Shield deposit asset catalog changed' ||
    message === 'External Shield deposit request is invalid'
  )
    return 'Could not prepare this receiving address. Select your token and network again.'
  if (
    message === 'Confidential funding requires an active software EVM Account' ||
    message === 'External Shield deposit Account has no EVM identity'
  )
    return 'Select a software account with Ethereum enabled, then try again.'
  if (message === 'NEAR refund account was not found') return 'Enter a NEAR account'
  if (
    message === 'External Shield deposit refund address is invalid' ||
    message === 'External Shield deposit requires a transparent Zcash refund address'
  )
    return 'A receiving address is unavailable for this account on the selected network.'
  if (readNearBalanceShortage(message)) return message
  const stage = (error as { depositStage?: unknown } | null)?.depositStage
  if (stage === 'account')
    return 'Could not access this account. Unlock your wallet again and retry.'
  if (stage === 'quote') return NO_SWAP_ROUTE_NOTICE
  if (stage === 'authorization') return 'Could not connect this account to the provider. Try again.'
  if (stage === 'storage') return 'Could not save the receiving address. Try again.'
  return 'Receiving address unavailable. Try again.'
}

const UNFUNDED_AUTO_REFRESH_MS = 3 * 60 * 60 * 1000

type ExternalShieldDepositLifecycle = Pick<
  ExternalShieldDeposit,
  | 'phase'
  | 'fundingObservedAt'
  | 'depositedAmountRaw'
  | 'providerStatus'
  | 'updatedAt'
  | 'expiresAt'
>

export function hasExternalShieldDepositFunding(record: ExternalShieldDepositLifecycle): boolean {
  return (
    record.fundingObservedAt !== undefined ||
    BigInt(record.depositedAmountRaw ?? '0') > 0n ||
    record.phase === 'processing' ||
    record.phase === 'ready' ||
    record.phase === 'refunded' ||
    ['INCOMPLETE_DEPOSIT', 'KNOWN_DEPOSIT_TX', 'PROCESSING', 'PENDING'].includes(
      record.providerStatus ?? ''
    )
  )
}

export function isExternalShieldDepositExpired(
  record: ExternalShieldDepositLifecycle,
  now = Date.now()
): boolean {
  return now >= record.expiresAt || record.providerStatus?.trim().toUpperCase() === 'EXPIRED'
}

export function isExternalShieldDepositPending(
  record: ExternalShieldDepositLifecycle,
  now = Date.now()
): boolean {
  return (
    record.phase === 'processing' ||
    (record.phase === 'awaiting-payment' &&
      (!isExternalShieldDepositExpired(record, now) || hasExternalShieldDepositFunding(record)))
  )
}

export function shouldAutoRefreshExternalShieldDeposit(
  record: ExternalShieldDepositLifecycle,
  now = Date.now()
): boolean {
  if (record.phase === 'ready' || record.phase === 'refunded') return false
  // Amounts may be absent while a deposit or refund is already in flight.
  return (
    hasExternalShieldDepositFunding(record) || now - record.updatedAt < UNFUNDED_AUTO_REFRESH_MS
  )
}

export function createExternalShieldDepositGraph(record: ExternalShieldDeposit): TransactionGraph {
  const transactionId = parseTransactionId(record.transactionId)
  const originId = parseTransactionSegmentId(
    `segment:confidential-external:${record.depositId}:origin`
  )
  const relayId = parseTransactionSegmentId(
    `segment:confidential-external:${record.depositId}:relay`
  )
  const destinationId = parseTransactionSegmentId(
    `segment:confidential-external:${record.depositId}:destination`
  )
  const sourceChainId = parseChainId(record.source.chainId).id
  return parseTransactionGraph({
    root: {
      id: transactionId,
      scope: {
        keyDomainId: parseKeyDomainId(record.keyDomainId),
        accountId: parseAccountId(record.accountId)
      },
      kind: 'shield',
      status: 'created',
      segmentIds: [originId, relayId, destinationId],
      createdAt: record.createdAt,
      updatedAt: record.createdAt,
      revision: 0,
      intent: {
        schemaVersion: 1,
        direction: 'incoming',
        shield: {
          schemaVersion: 1,
          operation: 'deposit',
          sourceDomain: 'public',
          destinationDomain: 'shield'
        },
        primaryAmount: {
          assetId: parseAssetId(record.source.assetId).id,
          amountRaw: record.amountRaw
        },
        counterAmount: {
          assetId: parseAssetId(record.destinationAssetId).id,
          amountRaw: record.expectedOutputRaw
        },
        recipient: { chainId: sourceChainId, address: record.depositAddress }
      }
    },
    segments: [
      {
        id: originId,
        transactionId,
        role: 'origin',
        target: { kind: 'onchain', chainId: sourceChainId },
        status: 'created',
        requiredForFinality: true,
        dependsOn: [],
        evidence: { externalReference: record.depositAddress },
        createdAt: record.createdAt,
        updatedAt: record.createdAt,
        revision: 0
      },
      {
        id: relayId,
        transactionId,
        role: 'relay',
        target: { kind: 'protocol', provider: 'Confidential Intents', account: record.signerId },
        status: 'created',
        requiredForFinality: true,
        dependsOn: [originId],
        evidence: { externalReference: `quote:${record.quote.correlationId}` },
        createdAt: record.createdAt,
        updatedAt: record.createdAt,
        revision: 0
      },
      {
        id: destinationId,
        transactionId,
        role: 'destination',
        target: { kind: 'protocol', provider: 'Confidential Intents', account: record.signerId },
        status: 'created',
        requiredForFinality: true,
        dependsOn: [relayId],
        createdAt: record.createdAt,
        updatedAt: record.createdAt,
        revision: 0
      }
    ]
  })
}

export function projectExternalShieldDepositActivityGraph(
  graph: TransactionGraph,
  record: ExternalShieldDeposit
): TransactionGraph {
  if (
    record.phase !== 'refunded' ||
    record.transactionId !== graph.root.id ||
    record.keyDomainId !== graph.root.scope.keyDomainId ||
    record.accountId !== graph.root.scope.accountId ||
    graph.root.status !== 'failed' ||
    !graph.root.failure ||
    !graph.root.id.startsWith('tx:confidential-external:')
  ) {
    return graph
  }
  const origin = graph.segments.find(segment => segment.role === 'origin')
  const refund =
    record.refundTransactionHash &&
    origin?.target.kind === 'onchain' &&
    !graph.segments.some(segment => segment.role === 'refund')
      ? {
          id: parseTransactionSegmentId(`segment:confidential-external:${record.depositId}:refund`),
          transactionId: graph.root.id,
          role: 'refund',
          target: origin.target,
          status: 'final',
          requiredForFinality: false,
          dependsOn: [origin.id],
          evidence: { transactionHash: record.refundTransactionHash },
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          revision: 0
        }
      : null
  if (!refund && graph.root.failure.code === 'refunded') return graph
  return parseTransactionGraph({
    root: {
      ...graph.root,
      failure: { ...graph.root.failure, code: 'refunded' },
      segmentIds: refund ? [...graph.root.segmentIds, refund.id] : graph.root.segmentIds,
      updatedAt: Math.max(graph.root.updatedAt, record.updatedAt)
    },
    segments: [
      ...graph.segments.map(segment =>
        segment.status === 'failed' && segment.failure
          ? { ...segment, failure: { ...segment.failure, code: 'refunded' } }
          : segment
      ),
      ...(refund ? [refund] : [])
    ]
  })
}
