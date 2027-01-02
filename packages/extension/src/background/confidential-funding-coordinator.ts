import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { isGasStationFundingActivityGraph } from '@/infrastructure/persistence/repositories/transaction-repository-support'
import type { Network } from '@/types'
import { isTransactionSubmissionUnknown } from '@/core/zcash/transfer-result'
import {
  NOIR_RECEIVE_REFERRAL,
  NOIR_SEND_REFERRAL,
  NOIR_SWAP_REFERRAL,
  type NoirIntentsReferral
} from '@/config/intents'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { developmentErrorArgs, logger } from '@/lib/logger'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  assertExternalShieldDepositQuoteFresh,
  assertReviewedShieldZcashDeposit,
  assertShieldZcashDepositDeadline,
  bindExternalShieldDepositQuote,
  externalShieldDepositQuoteRoute,
  hasExternalShieldDepositFunding,
  isExternalShieldDepositAwaitingSubmission,
  matchesExternalShieldDepositRequest,
  shouldAutoRefreshExternalShieldDeposit,
  ExternalShieldDepositError,
  type ExternalShieldDepositFailureStage,
  type ReviewedShieldZcashDeposit
} from '@/core/services/confidential-funding/confidential-external-deposit'
import { isAddress, toHex } from 'viem'
import { supportsLedgerNativeZecConfidentialSwap } from '@/core/chains/evm/execution-capability'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import { externalRecipientsMatch, isValidExternalRecipient } from './confidential-funding-recipient'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { SwapToken } from '@/core/services/intents-api'
import type { OneClickOrder, OneClickViewer } from '@/core/services/near-intents/one-click-order'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import {
  resolveIntentsEvmAssets,
  resolveIntentsEvmChainId
} from '@/core/services/intents-evm-assets'
import { resolveManagedIntentsAssets } from '@/core/services/intents-managed-assets'
import type { ChainId } from '@/core/chains/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { KeyringError } from '@/core/keyring/protocol/errors'
import {
  getZcashChainId,
  parseAssetId,
  parseChainId,
  type AssetDefinitionInput,
  type AssetRegistry
} from '@/core/chains/registry'
import {
  CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT,
  CONFIDENTIAL_WITHDRAW_MIN_COUNT,
  type ConfidentialFundingPurpose,
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  buildConfidentialPortfolioView,
  aggregateConfidentialSettlement,
  assertDirectConfidentialWithdrawIntentBinding,
  assertConfidentialIntentBinding,
  assertConfidentialQuoteBinding,
  createConfidentialFundingGraph,
  createExternalShieldDepositGraph,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval,
  confidentialQuoteAppFeeBps,
  filterConfidentialPortfolioMappings,
  getConfidentialAvailableForAsset,
  mergeConfidentialBalancesIntoPortfolio,
  projectConfidentialOnlyEvmAssets,
  mergeConfidentialWithdrawObservation,
  needsConfidentialSubmissionCheck,
  normalizeConfidentialWithdrawRequest,
  splitConfidentialFundingAmount,
  scaleConfidentialBaseAmount,
  type ConfidentialFundingPlan,
  type ConfidentialFundingPreview,
  type ConfidentialFundingReview,
  type ConfidentialPortfolioAssetMapping,
  type ConfidentialQuote,
  type ConfidentialWithdrawRequest,
  type ConfidentialWithdrawRow,
  type CreateExternalShieldDepositInput,
  type ExternalShieldDeposit,
  type ExternalShieldDepositScope
} from '@/core/services/confidential-funding'
import {
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId,
  type TransactionSegmentEvidence,
  type TransactionFailureCode,
  type TransactionLifecycleStatus,
  type TransactionGraph
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/ports/repositories'
import {
  buildEvmTransfer,
  broadcastSignedEvmTransaction,
  createConfiguredEvmRpcClient,
  createEvmTransactionSegmentEvent,
  estimateEvmTransferFee,
  EvmRpcError,
  EvmTransactionError,
  isEvmSpeedUpReplacement,
  observeEvmTransaction,
  parseEvmFeeSelection,
  parsePreparedEvmTransfer,
  type EvmBroadcastRpc,
  type EvmFeeSelection,
  type EvmTransactionRpc
} from '@/infrastructure/chains/evm'
import type { EvmNetworkConfig } from '@/config/networks'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import {
  ConfidentialFundingApi,
  ConfidentialFundingApiError,
  parseConfidentialOneClickStatus,
  readConfidentialQuoteAppFees,
  type ConfidentialBalance,
  type ConfidentialPrivateOrder,
  type ConfidentialSession,
  type ConfidentialStatus
} from '@/services/confidential/confidential-funding-api'
import {
  ConfidentialFundingSigner,
  requireConfidentialPea,
  type ConfidentialHardwareMessageReview,
  type ConfidentialSigningIdentity
} from './confidential-funding-signer'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'
import {
  NativeZecIntentsSwapCoordinator,
  type NativeZecActiveAccountSnapshot
} from './native-zec-intents-swap'
import { ShieldDappCoordinator, shieldDappSiteFingerprint } from './shield-dapp-coordinator'
import type { ShieldDappOperationReport } from '@/core/services/confidential-funding/shield-dapp-projection'
import type { authorizeOneClickOrderOwner, queryOneClickOrderStatus } from './one-click-status'
import { OneClickAuthorizationRequired } from './one-click-status-client'
import {
  sameNativeZecQuoteBinding,
  zecToZats,
  type PrepareNativeZecIntentsSwapInput
} from '@/core/services/native-zec-intents-swap'
import type { QuoteBinding } from '@/types/wallet'

const SESSION_REFRESH_BUFFER_MS = 60_000
const CLUSTER_DEPOSIT_PREFETCH_MS = 60_000
const MAX_CLUSTER_DEPOSIT_PREFETCHES = 32
export const CONFIDENTIAL_FUNDING_MONITOR_ALARM = 'confidential-funding-monitor'

const EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS = 10_000
const EXTERNAL_DEPOSIT_STATUS_BACKOFF_MAX_MS = 120_000
const EXTERNAL_DEPOSIT_STATUS_FRESH_MS = 20_000
const CONFIDENTIAL_FUNDING_MONITOR_DELAY_MINUTES = 20 / 60
const INTENT_QUOTE_EXPIRED = 'INTENT_QUOTE_EXPIRED'
export type ClusterRejectionReason = 'APP_FEE_REJECTED_2002' | 'BACKEND_CONFIRMED_REJECTION'
const TERMINAL_PHASES = new Set<ConfidentialFundingPlan['phase']>([
  'ready',
  'partial',
  'refunded',
  'failed',
  'expired',
  'cancelled'
])

function isTerminalPhase(phase: ConfidentialFundingPlan['phase']): boolean {
  return TERMINAL_PHASES.has(phase)
}

function isClusterRejectionReason(value: unknown): value is ClusterRejectionReason {
  return value === 'APP_FEE_REJECTED_2002' || value === 'BACKEND_CONFIRMED_REJECTION'
}

function isExplicitAppFeeRejection(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !error.ambiguous &&
    error.status === 200 &&
    error.businessCode === 2002
  )
}

const confidentialMonitoringQueue = new SerialTaskQueue()
const REFUND_STATUS_CHECK_INTERVAL_MS = 60_000

function refundStatusCheckInterval(plan: ConfidentialFundingPlan, now: number): number {
  const days = Math.max(0, Math.floor((now - plan.createdAt) / 86_400_000))
  return Math.min(3_600_000, REFUND_STATUS_CHECK_INTERVAL_MS * 2 ** Math.min(days, 6))
}

// Execution failure does not prove that the protocol has finished returning funds.
function needsRefundObservation(plan: ConfidentialFundingPlan): boolean {
  if (
    !['failed', 'expired', 'cancelled', 'partial'].includes(plan.phase) ||
    isRecoverableLocalFailure(plan)
  )
    return false
  if (plan.orderId || plan.withdraws.some(row => row.intentHash)) {
    return plan.withdraws.some(
      row => !['SUCCESS', 'COMPLETED', 'REFUNDED'].includes(normalizeStatus(row.status))
    )
  }
  return Boolean(
    plan.requiresDeposit &&
    plan.preparedDeposit?.transactionHash &&
    plan.depositQuote &&
    !['DEPOSIT_REVERTED', 'DEPOSIT_CANCELLED', 'DEPOSIT_REPLACED'].includes(plan.errorStatus ?? '')
  )
}

function isRecoverableLocalFailure(plan: ConfidentialFundingPlan): boolean {
  return (
    plan.phase === 'failed' &&
    plan.errorStatus === 'LOCAL_PROCESSING_FAILED' &&
    plan.requiresDeposit &&
    Boolean(plan.preparedDeposit?.transactionHash)
  )
}

function isDirectWithdraw(plan: ConfidentialFundingPlan): boolean {
  return (
    plan.operation === 'withdraw' ||
    plan.operation === 'swap' ||
    plan.operation === 'confidential-transfer'
  )
}

function needsOneClickOwnerStatus(plan: ConfidentialFundingPlan): boolean {
  return isDirectWithdraw(plan) || plan.operation === 'deposit' || plan.operation === 'cluster'
}

function isUnsignedDirectWithdraw(plan: ConfidentialFundingPlan): boolean {
  return (
    isDirectWithdraw(plan) &&
    (plan.phase === 'authorized' ||
      plan.phase === 'signing-withdraws' ||
      (plan.phase === 'needs-auth' &&
        (plan.resumePhase === 'authorized' || plan.resumePhase === 'signing-withdraws'))) &&
    !plan.frozenRequest &&
    !plan.withdraws.some(row => row.signedPayload)
  )
}

interface ConfidentialFundingRouteInput {
  readonly source: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    amountRaw: string
  }>
  readonly destination: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
  }>
  readonly slippageBps: number
  readonly feeTier?: NetworkFeeTier
  readonly feeSelection?: EvmFeeSelection
  readonly stationPaysGas?: boolean
  readonly gasStationBuffer?: boolean
  readonly dedupKey?: string
  readonly externalRecipient?: string
  readonly confidentialRecipient?: string
  readonly purpose?: ConfidentialFundingPurpose
  /** Shield send only. Cover uses EXACT_OUTPUT; fee deducted uses EXACT_INPUT. */
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  /** What an external recipient must get, when it is not the source asset. */
  readonly exactOutputRaw?: string
  /** Reuse the Activity plan created when Gas Station funding started. */
  readonly reservedPlanId?: string
}

export type PrepareConfidentialFundingInput = ConfidentialFundingRouteInput &
  (
    | Readonly<{
        network: Network
        keyDomainId: string
        accountId: string
        operation: 'deposit' | 'withdraw' | 'swap' | 'confidential-transfer'
        sourceDomain: 'public' | 'private' | 'shield'
        destinationDomain: 'public' | 'private' | 'shield'
      }>
    | Readonly<{
        network: Network
        keyDomainId: string
        accountId: string
        operation: 'cluster'
        sourceDomain: 'public' | 'private' | 'shield'
        destinationDomain: 'public' | 'private'
      }>
    | Readonly<{
        operation?: never
        network?: never
        keyDomainId?: never
        accountId?: never
        sourceDomain?: never
        destinationDomain?: never
      }>
  )

function withdrawalReferral(
  input: Pick<ConfidentialFundingPlan, 'operation' | 'purpose'>
): NoirIntentsReferral {
  return input.operation === 'swap' || input.purpose === 'native-zec-swap'
    ? NOIR_SWAP_REFERRAL
    : NOIR_SEND_REFERRAL
}

function directConfidentialRecipientType(
  operation: string | undefined
): 'CONFIDENTIAL_INTENTS' | 'DESTINATION_CHAIN' {
  return operation === 'swap' || operation === 'confidential-transfer'
    ? 'CONFIDENTIAL_INTENTS'
    : 'DESTINATION_CHAIN'
}

function keepsFrozenConfidentialQuote(plan: {
  readonly operation?: string
  readonly purpose?: string
  readonly swapQuote?: ConfidentialQuote
}): boolean {
  return (
    plan.operation === 'swap' ||
    plan.operation === 'confidential-transfer' ||
    plan.purpose === 'native-zec-swap' ||
    (plan.operation === 'withdraw' && plan.swapQuote !== undefined)
  )
}

type ClusterFundingInput = Extract<PrepareConfidentialFundingInput, { operation: 'cluster' }>

function clusterDepositBinding(input: ClusterFundingInput, identity: ConfidentialSigningIdentity) {
  return {
    originAsset: input.source.protocolAssetId,
    destinationAsset: input.source.protocolAssetId,
    amountRaw: input.source.amountRaw,
    signerId: identity.address,
    refundTo:
      input.sourceDomain === 'private' && input.destinationDomain !== 'public'
        ? requireConfidentialPea(identity).toLowerCase()
        : identity.address,
    recipient: identity.address,
    depositType: 'ORIGIN_CHAIN' as const,
    refundType: 'ORIGIN_CHAIN' as const,
    recipientType: 'CONFIDENTIAL_INTENTS' as const,
    slippageBps: input.slippageBps
  }
}

function clusterWithdrawRefundTo(
  sourceDomain: string | undefined,
  destinationDomain: string | undefined,
  recipient: string
): string | undefined {
  // Private-to-public Cluster withdraws refund to the same public recipient.
  return sourceDomain === 'private' && destinationDomain === 'public'
    ? recipient.toLowerCase()
    : undefined
}

export interface ConfidentialFundingCoordinatorOptions {
  readonly network: Network
  readonly api: ConfidentialFundingApi
  readonly authorizeOneClickOrderOwner: typeof authorizeOneClickOrderOwner
  readonly queryOneClickOrderStatus: typeof queryOneClickOrderStatus
  readonly store: ChromeConfidentialFundingStore
  readonly signer: ConfidentialFundingSigner
  readonly getActiveGenerationId?: () => Promise<string | null>
  readonly repository: TransactionRepository
  readonly assets: AssetRegistry
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly assetMappings: readonly ConfidentialPortfolioAssetMapping[]
  readonly protocolTokens?: readonly SwapToken[]
  readonly getProtocolTokens?: () => readonly SwapToken[]
  readonly getNativeZecActiveAccount?: () => NativeZecActiveAccountSnapshot
  readonly quoteZcashShieldDeposit?: (
    deposit: ExternalShieldDeposit
  ) => Promise<ReviewedShieldZcashDeposit>
  readonly broadcastZcashShieldDeposit?: (
    payment: ReviewedShieldZcashDeposit,
    verifySite: () => Promise<void>
  ) => Promise<{ txHash: string }>
  // Solana deposit refunds and Shield payouts of SOL or Solana USDC go only to the account's own
  // Solana address or its task legs.
  readonly isOwnSolanaAddress?: (
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    address: string
  ) => Promise<boolean>
  // An EVM task leg of this account may sweep into Shield; it is its own deposit's refund address.
  readonly isOwnEvmTaskLeg?: (
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    address: string
  ) => Promise<boolean>
  readonly scheduleMonitoring?: (delayInMinutes?: number) => Promise<void>
  readonly refreshPortfolio?: (
    target: Readonly<{
      keyDomainId: string
      accountId: string
      chainIds: readonly string[]
      domain?: 'chain' | 'confidential'
      balanceUpdated?: true
    }>
  ) => Promise<void>
  readonly onActivityChanged?: (
    scope: Readonly<{
      network: Network
      keyDomainId: string
      accountId: string
    }>
  ) => Promise<void>
  readonly now?: () => number
  readonly createId?: () => string
}

function evmRefundViewer(refundTo: string, identity: ConfidentialSigningIdentity): OneClickViewer {
  const address = refundTo.toLowerCase()
  if (address === identity.address.toLowerCase())
    return { chainFamily: 'evm', walletAddress: refundTo, signingMode: 'public' }
  if (address === identity.peaAddress?.toLowerCase())
    return { chainFamily: 'evm', walletAddress: refundTo, signingMode: 'private' }
  throw new Error('Confidential refund address does not belong to the current account')
}

function isPositiveRaw(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value)
}

function isRawAmount(value: string): boolean {
  return /^(0|[1-9]\d*)$/.test(value)
}

/**
 * A Shield receive is settled only by this deposit address's provider amount.
 * An account-wide balance change can belong to another transfer of the same asset.
 */
function shieldDepositHasArrived(input: {
  readonly protocolStatus: string
  readonly settledAmountOutRaw: string | undefined
  readonly minimumOutputRaw: string
}): boolean {
  const normalized = normalizeStatus(input.protocolStatus)
  return (
    (normalized === 'SUCCESS' || normalized === 'COMPLETED') &&
    input.settledAmountOutRaw !== undefined &&
    isPositiveRaw(input.settledAmountOutRaw) &&
    isRawAmount(input.minimumOutputRaw) &&
    BigInt(input.settledAmountOutRaw) >= BigInt(input.minimumOutputRaw)
  )
}

function externalDepositSettlementError(
  settledAmountRaw: string | undefined,
  minimumOutputRaw: string
): string | undefined {
  return settledAmountRaw !== undefined &&
    isPositiveRaw(settledAmountRaw) &&
    BigInt(settledAmountRaw) < BigInt(minimumOutputRaw)
    ? 'DEPOSIT_AMOUNT_TOO_LOW'
    : undefined
}

function isBoundedLabel(value: string, maximumLength = 64): boolean {
  return (
    value.length > 0 &&
    value.length <= maximumLength &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  )
}

function quoteDeadline(quote: ConfidentialQuote): number {
  const value = Date.parse(quote.quote.deadline)
  if (!Number.isSafeInteger(value)) throw new Error('Confidential quote deadline is invalid')
  return value
}

function minimumAmountError(error: unknown): error is ConfidentialFundingApiError {
  return (
    error instanceof ConfidentialFundingApiError &&
    error.status !== null &&
    error.status >= 400 &&
    error.status < 500 &&
    /minimum|min amount|too (?:small|low)|below/i.test(error.message)
  )
}

function authenticationError(error: unknown): boolean {
  if (error instanceof OneClickAuthorizationRequired) return true
  if (error instanceof ConfidentialFundingApiError && [401, 403].includes(error.status ?? -1)) {
    return true
  }
  return (
    error instanceof Error &&
    /active evm account|wallet account changed|locked|unlock|credential|authorization|session/i.test(
      error.message
    )
  )
}

function retryableFundingError(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    (error.ambiguous ||
      error.status === null ||
      error.status >= 500 ||
      [408, 409, 425, 429].includes(error.status))
  )
}

function definitiveHistoryAuthRejection(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !error.ambiguous &&
    error.status !== null &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 409, 425, 429].includes(error.status)
  )
}

function normalizeStatus(value: string): string {
  return value.trim().toUpperCase()
}

function isIntentQuoteExpiry(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !retryableFundingError(error) &&
    /^quote has expired\.?$/i.test(error.message.trim())
  )
}

function isUnfundedIntentStatus(status: ConfidentialStatus): boolean {
  return (
    ['PENDING_DEPOSIT', 'EXPIRED', 'CANCELLED'].includes(normalizeStatus(status.status)) &&
    !status.transactionHash &&
    !/[1-9]/.test(status.depositedAmountRaw ?? '') &&
    !/[1-9]/.test(status.settledAmountOutRaw ?? '')
  )
}

function confirmationFailureDetails(error: unknown): string {
  if (error instanceof ConfidentialFundingApiError)
    return `source=confidential-api httpStatus=${error.status ?? 'unavailable'} businessCode=${error.businessCode ?? 'unavailable'}`
  if (error instanceof EvmRpcError) return `source=evm-rpc code=${error.code}`
  if (error instanceof EvmTransactionError) return `source=evm-transaction code=${error.code}`
  if (error instanceof KeyringError) return `source=keyring code=${error.code}`
  return 'source=unclassified'
}

function failureCode(status: string): TransactionFailureCode {
  const normalized = normalizeStatus(status)
  if (normalized === 'REFUNDED') return 'refunded'
  if (normalized === 'EXPIRED') return 'expired'
  if (normalized === 'CANCELLED') return 'cancelled'
  return 'relay-failed'
}

function phaseForSettlement(
  settlement: ReturnType<typeof aggregateConfidentialSettlement>
): ConfidentialFundingPlan['phase'] {
  switch (settlement) {
    case 'success':
      return 'ready'
    case 'partial':
      return 'partial'
    case 'refunded':
      return 'refunded'
    case 'expired':
      return 'expired'
    case 'cancelled':
      return 'cancelled'
    case 'failed':
      return 'failed'
    default:
      return 'processing'
  }
}

function validQuoteTimeEstimateSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function reviewFromPlan(
  plan: ConfidentialFundingPlan,
  assets: AssetRegistry
): ConfidentialFundingReview {
  const prepared = plan.preparedDeposit
    ? parsePreparedEvmTransfer(plan.preparedDeposit.preparedTransfer)
    : null
  const sourceFeeAsset = prepared
    ? assets.list(parseChainId(plan.source.chainId).id).find(entry => entry.asset.kind === 'native')
    : undefined
  const quoteTimeEstimateSeconds =
    plan.operation === 'deposit'
      ? plan.depositQuote?.quote.timeEstimate
      : keepsFrozenConfidentialQuote(plan)
        ? plan.swapQuote?.quote.timeEstimate
        : plan.operation === 'withdraw'
          ? plan.quoteTimeEstimateSeconds
          : undefined
  const quoteAppFeeBps =
    plan.reviewedAppFeeBps ?? confidentialQuoteAppFeeBps(plan.swapQuote ?? plan.depositQuote)
  return Object.freeze({
    planId: plan.planId,
    ...(plan.purpose ? { purpose: plan.purpose } : {}),
    ...(plan.operation ? { operation: plan.operation } : {}),
    ...(plan.sourceDomain ? { sourceDomain: plan.sourceDomain } : {}),
    ...(plan.destinationDomain ? { destinationDomain: plan.destinationDomain } : {}),
    network: plan.network,
    keyDomainId: plan.keyDomainId,
    accountId: plan.accountId,
    transactionId: plan.transactionId,
    phase: plan.phase,
    payloadFingerprint: plan.approvalFingerprint,
    expiresAt: plan.approvalExpiresAt,
    requiresDeposit: plan.requiresDeposit,
    ...(plan.depositQuote?.quote.depositAddress
      ? { depositAddress: plan.depositQuote.quote.depositAddress }
      : {}),
    sourceAmountRaw: plan.source.amountRaw,
    expectedOutputRaw: plan.expectedOutputRaw,
    minimumOutputRaw: plan.minimumOutputRaw,
    sourceAddress: plan.source.address,
    destinationAddress: plan.destination.address,
    ...(plan.externalRecipient ? { externalRecipient: plan.externalRecipient } : {}),
    withdrawCount: plan.withdraws.length,
    ...(validQuoteTimeEstimateSeconds(quoteTimeEstimateSeconds)
      ? { quoteTimeEstimateSeconds }
      : {}),
    ...(quoteAppFeeBps > 0 || plan.operation === 'swap' || plan.purpose === 'native-zec-swap'
      ? { quoteAppFeeBps }
      : {}),
    ...(plan.operation === 'swap' || plan.purpose === 'native-zec-swap'
      ? {
          slippageBps: plan.slippageBps,
          ...(plan.swapQuote?.quote.withdrawFee !== undefined
            ? { quoteWithdrawFeeRaw: plan.swapQuote.quote.withdrawFee }
            : {}),
          ...(plan.swapQuote?.quote.refundFee !== undefined
            ? { quoteRefundFeeRaw: plan.swapQuote.quote.refundFee }
            : {})
        }
      : {}),
    ...(prepared && sourceFeeAsset
      ? {
          sourceNetworkFee: Object.freeze({
            raw: (
              BigInt(prepared.transaction.gasLimit) *
              BigInt(
                prepared.transaction.type === 'legacy'
                  ? prepared.transaction.gasPrice
                  : prepared.transaction.maxFeePerGas
              )
            ).toString(),
            symbol: sourceFeeAsset.metadata.symbol,
            decimals: sourceFeeAsset.metadata.decimals
          }),
          sourceEvmFee: Object.freeze({
            transactionType: prepared.transaction.type,
            gasLimit: prepared.transaction.gasLimit,
            ...(prepared.transaction.type === 'legacy'
              ? { gasPriceWei: prepared.transaction.gasPrice }
              : {
                  maxFeePerGasWei: prepared.transaction.maxFeePerGas,
                  maxPriorityFeePerGasWei: prepared.transaction.maxPriorityFeePerGas
                })
          })
        }
      : {})
  })
}

function confidentialSigningChainId(sourceChainId: string, destinationChainId: string): ChainId {
  const destination = parseChainId(destinationChainId)
  if (destination.namespace === 'eip155') return destination.id
  const source = parseChainId(sourceChainId)
  if (source.namespace === 'eip155') return source.id
  throw new Error('Confidential funding requires an EVM signing chain')
}

interface ShieldZcashSubmission {
  readonly origin: string
  readonly payment: ReviewedShieldZcashDeposit
  readonly verifySite: () => Promise<void>
}

function directApprovalIntent(plan: ConfidentialFundingPlan): unknown {
  return {
    dappSiteFingerprint: plan.dappSiteFingerprint,
    network: plan.network,
    keyDomainId: plan.keyDomainId,
    accountId: plan.accountId,
    operation: plan.operation,
    sourceDomain: plan.sourceDomain,
    destinationDomain: plan.destinationDomain,
    source: plan.source,
    destination: plan.destination,
    signerId: plan.signerId,
    externalRecipient: plan.externalRecipient,
    purpose: plan.purpose,
    addressIndex: plan.addressIndex,
    slippageBps: plan.slippageBps,
    expectedOutputRaw: plan.expectedOutputRaw,
    minimumOutputRaw: plan.minimumOutputRaw,
    expiresAt: plan.approvalExpiresAt,
    depositQuote: plan.depositQuote,
    swapQuote: plan.swapQuote,
    reviewedAppFeesFingerprint: plan.reviewedAppFeesFingerprint,
    preparedDeposit: plan.preparedDeposit,
    withdraws: plan.withdraws
  }
}

export class ConfidentialFundingCoordinator {
  private readonly authenticating = new Map<string, Promise<ConfidentialSession>>()
  private readonly balanceRefreshes = new Map<
    string,
    DedupPromise<readonly ConfidentialBalance[]>
  >()
  private readonly rpcByChain = new Map<string, EvmTransactionRpc & EvmBroadcastRpc>()
  private readonly clusterDepositPrefetches = new Map<
    string,
    { expiresAt: number; quote: Promise<ConfidentialQuote> }
  >()
  private readonly continuingByPlan = new Map<string, Promise<ConfidentialFundingPlan>>()
  private readonly confirmingByPlan = new Map<
    string,
    Readonly<{
      fingerprint: string
      promise: Promise<ConfidentialFundingPlan>
    }>
  >()
  private readonly cancellingPlans = new Set<string>()
  private readonly zcashDepositSubmissions = new Map<string, Promise<ShieldDappOperationReport>>()
  private readonly refreshingExternalDeposits = new Map<
    string,
    Readonly<{ promise: Promise<ExternalShieldDeposit>; force: boolean }>
  >()
  private readonly oneClickStatusQueries = new Map<string, Promise<ConfidentialStatus | null>>()
  private readonly oneClickStatusState = new Map<
    string,
    | { kind: 'fresh'; until: number; status: ConfidentialStatus }
    | { kind: 'backoff'; until: number; backoffMs: number }
  >()
  private readonly externalBalanceRefreshQueues = new Map<string, Promise<void>>()
  private readonly reconciledTerminalExternalDeposits = new Set<string>()
  private readonly prepareQueue = new SerialTaskQueue()
  private readonly reservationQueue = new SerialTaskQueue()
  private readonly nativeZecIntents: NativeZecIntentsSwapCoordinator
  private readonly shieldDapp: ShieldDappCoordinator
  private readonly now: () => number
  private readonly createId: () => string

  constructor(private readonly options: ConfidentialFundingCoordinatorOptions) {
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
    const nativeIdentity = async (scope: { walletId: string; accountId: string }) => {
      const identity = await this.resolveShieldAccountIdentity()
      if (
        identity.context.chainAccount.scope.keyDomainId !== scope.walletId ||
        identity.context.chainAccount.scope.accountId !== scope.accountId
      )
        throw new Error('Native ZEC Confidential account changed')
      return identity
    }
    this.nativeZecIntents = new NativeZecIntentsSwapCoordinator({
      ...options,
      getActiveAccount: options.getNativeZecActiveAccount,
      resolveConfidentialIdentity: async scope => (await nativeIdentity(scope)).address,
      resolveHardwareConfidentialViewer: async scope => {
        const identity = await nativeIdentity(scope)
        const source = identity.context.keyDomainSource
        if (source.kind !== 'hardware') return undefined
        if (
          !supportsLedgerNativeZecConfidentialSwap(source) ||
          identity.address !== scope.recipient
        )
          throw new Error('Native ZEC Confidential account is unavailable')
        return { chainFamily: 'evm', signingMode: 'public', walletAddress: identity.address }
      },
      authorizeConfidentialIdentity: async scope => {
        const identity = await nativeIdentity(scope)
        if (identity.address !== scope.recipient)
          throw new Error('Native ZEC Confidential account changed')
        await this.ensureSession(identity, true)
      },
      quoteConfidential: input =>
        options.api.quote({
          ...input,
          recipient: input.signerId,
          depositType: 'ORIGIN_CHAIN',
          refundType: 'ORIGIN_CHAIN',
          recipientType: 'CONFIDENTIAL_INTENTS',
          dry: false
        })
    })
    for (const network of options.evmNetworks) {
      this.rpcByChain.set(network.chainId, createConfiguredEvmRpcClient(options.network, network))
    }
    this.shieldDapp = new ShieldDappCoordinator({
      network: options.network,
      api: options.api,
      store: options.store,
      signer: options.signer,
      assets: options.assets,
      evmNetworks: options.evmNetworks,
      assetMappings: options.assetMappings,
      protocolTokens: options.protocolTokens,
      getProtocolTokens: options.getProtocolTokens,
      getNativeZecActiveAccount: options.getNativeZecActiveAccount,
      now: this.now,
      prepare: (siteFingerprint, value) => this.prepare(value, siteFingerprint),
      createExternalDeposit: (siteFingerprint, value) =>
        this.createExternalDeposit(value, siteFingerprint),
      refreshBalances: (scope, authorize) => this.refreshBalances(scope, authorize),
      refreshExternalDeposit: depositId => this.refreshExternalDeposit(depositId),
      continuePlan: planId => this.continuePlan(planId),
      updatePlan: (plan, changes) => this.updatePlan(plan, changes),
      readUsableSessionForPlan: plan => this.readUsableSessionForPlan(plan),
      finishArrivedShieldDeposit: plan => this.finishArrivedShieldDeposit(plan),
      isIdleShieldPlan: plan =>
        plan.phase === 'prepared' ||
        needsConfidentialSubmissionCheck(plan) ||
        (isTerminalPhase(plan.phase) && !isRecoverableLocalFailure(plan))
    })
  }

  getPortfolioAssetDefinitions(model: PortfolioReadModel | null): readonly AssetDefinitionInput[] {
    if (!model) return []
    return Object.freeze(
      model.assets.flatMap(asset => {
        if (asset.source !== 'protocol' || !asset.asset.chainId.startsWith('eip155:')) return []
        const entry = this.options.assets.get(asset.asset.id)
        if (!entry || entry.source !== 'protocol' || entry.verification !== 'trusted') return []
        return [
          Object.freeze({
            chainId: entry.asset.chainId,
            namespace: entry.asset.namespace,
            reference: entry.asset.reference,
            kind: entry.asset.kind,
            metadata: entry.metadata,
            source: entry.source,
            verification: entry.verification
          })
        ]
      })
    )
  }

  prepareNativeZecIntentsSwap(input: PrepareNativeZecIntentsSwapInput) {
    return this.nativeZecIntents.prepare(input)
  }

  getNativeZecIntentsSwap(quoteId: string) {
    return this.nativeZecIntents.get(quoteId)
  }

  hasNativeZecIntentsDeposit(depositAddress: string) {
    return this.nativeZecIntents.hasDepositAddress(depositAddress)
  }

  cancelNativeZecIntentsSwap(quoteId: string) {
    return this.nativeZecIntents.cancel(quoteId)
  }

  async authorizeNativeZecHardwareSpend(
    input: Readonly<{
      walletId: string
      accountId: string
      binding: QuoteBinding
      to?: string
      amount?: string
      fundingSource?: string
      expiresAt: number
    }>,
    validateReview: () => Promise<void>
  ): Promise<void> {
    const review = await this.nativeZecIntents.get(input.binding.quoteHandle ?? '')
    const viewer = review.quoteBinding.oneClickOrder?.viewer
    const expiresAt = Math.min(review.expiresAt, input.expiresAt)
    if (
      review.walletId !== input.walletId ||
      review.accountId !== input.accountId ||
      !review.fundingSource ||
      input.fundingSource !== review.fundingSource ||
      input.to !== review.depositAddress ||
      !input.amount ||
      zecToZats(input.amount) !== review.amountZats ||
      expiresAt <= this.now() ||
      viewer?.chainFamily !== 'evm' ||
      viewer.signingMode !== 'public' ||
      viewer.walletAddress !== review.destination.recipient ||
      !sameNativeZecQuoteBinding(input.binding, review.quoteBinding)
    )
      throw new Error('Native ZEC Confidential quote changed. Review again.')

    const identity = await this.resolveShieldAccountIdentity()
    const { chainAccount, keyDomainSource } = identity.context
    if (
      !supportsLedgerNativeZecConfidentialSwap(keyDomainSource) ||
      chainAccount.scope.keyDomainId !== input.walletId ||
      chainAccount.scope.accountId !== input.accountId ||
      identity.address !== viewer.walletAddress
    )
      throw new Error('Native ZEC Confidential account changed')

    await this.ensureSession(identity, true, expiresAt, {
      purpose: 'confidential-session',
      validate: validateReview
    })
    await validateReview()
    await this.authorizeHardwareOrder(identity, expiresAt, validateReview)
    await this.nativeZecIntents.get(review.quoteId)
    if (expiresAt <= this.now())
      throw new Error('Native ZEC Confidential quote expired. Review again.')
  }

  private async authorizeHardwareOrder(
    identity: ConfidentialSigningIdentity,
    expiresAt: number | undefined,
    validateReview: () => Promise<void>
  ): Promise<void> {
    const { scope } = identity.context.chainAccount
    await this.options.authorizeOneClickOrderOwner(
      {
        network: this.options.network,
        walletId: scope.keyDomainId,
        accountId: scope.accountId,
        viewer: { chainFamily: 'evm', signingMode: 'public', walletAddress: identity.address }
      },
      async challenge => {
        const signature = await this.options.signer.signHardwarePersonalMessage({
          identity,
          chainId: scope.chainId,
          payload: challenge.message,
          expiresAt: Math.min(expiresAt ?? Infinity, challenge.expiresAt),
          hardwareReview: { purpose: 'confidential-order-status', validate: validateReview }
        })
        signature[64] += 27
        return { signature: toHex(signature) }
      }
    )
  }

  claimNativeZecIntentsSpend(
    input: Readonly<{
      walletId: string
      accountId: string
      transactionId: string
      binding: QuoteBinding
      to: string
      amount: string
      fundingSource: string
      sourceAddress?: string
    }>
  ) {
    return this.nativeZecIntents.claimSpend(input)
  }

  async createExternalDeposit(
    input: CreateExternalShieldDepositInput,
    dappSiteFingerprint?: string
  ): Promise<ExternalShieldDeposit> {
    return this.prepareQueue.run(async () => {
      let stage: ExternalShieldDepositFailureStage = 'request'
      try {
        return await this.createExternalDepositExclusive(input, dappSiteFingerprint, next => {
          stage = next
        })
      } catch (error) {
        throw new ExternalShieldDepositError(stage, error)
      }
    })
  }

  hasExternalDepositAsset(source: CreateExternalShieldDepositInput['source']): boolean {
    const asset = this.options.assets.get(source.assetId)
    if (!asset) return false
    const catalog = this.options.getProtocolTokens?.() ?? this.options.protocolTokens
    if (catalog && asset.asset.namespace === 'erc20') {
      // A contract may have multiple protocol representations. Bind the selected one
      // independently of the portfolio's single default mapping for that contract.
      const token = catalog.find(item => item.assetId === source.protocolAssetId)
      const resolved = token ? resolveIntentsEvmAssets([token], this.options.evmNetworks)[0] : null
      return Boolean(
        resolved &&
        resolved.assetId === source.assetId &&
        resolved.chainId === source.chainId &&
        resolved.decimals === asset.metadata.decimals
      )
    }
    return this.options.assetMappings.some(
      mapping =>
        mapping.assetId === source.assetId && mapping.protocolAssetId === source.protocolAssetId
    )
  }

  hasCurrentFundingAssets(input: PrepareConfidentialFundingInput): boolean {
    const catalog = this.options.getProtocolTokens?.() ?? this.options.protocolTokens
    if (!catalog) return true
    return [input.source, input.destination].every(route => {
      const token = catalog.find(item => item.assetId === route.protocolAssetId)
      const registered = this.options.assets.get(route.assetId)
      return (
        token !== undefined &&
        registered !== undefined &&
        token.blockchain === route.chainName &&
        token.decimals === registered.metadata.decimals &&
        this.options.assetMappings.some(
          mapping =>
            mapping.assetId === route.assetId && mapping.protocolAssetId === route.protocolAssetId
        )
      )
    })
  }

  private async createExternalDepositExclusive(
    input: CreateExternalShieldDepositInput,
    dappSiteFingerprint: string | undefined,
    setStage: (stage: ExternalShieldDepositFailureStage) => void
  ): Promise<ExternalShieldDeposit> {
    const chain = parseChainId(input.source.chainId)
    const isZcash = chain.id === getZcashChainId(this.options.network)
    // Solana sources are the account's own deposits and task-leg sweeps; refunds return to them.
    const isSolana = chain.namespace === 'solana'
    const asset = this.options.assets.get(input.source.assetId)
    const requestedAmountRaw = input.source.amountRaw
    const minimumMode = requestedAmountRaw === undefined
    const slippageBps = input.slippageBps === undefined ? (minimumMode ? 0 : 50) : input.slippageBps
    if (
      input.network !== this.options.network ||
      (!isZcash && !isSolana && chain.namespace !== 'eip155') ||
      parseAssetId(input.source.assetId).chainId !== chain.id ||
      !asset ||
      !this.hasExternalDepositAsset(input.source) ||
      (requestedAmountRaw !== undefined && !isPositiveRaw(requestedAmountRaw)) ||
      !Number.isSafeInteger(slippageBps) ||
      slippageBps < 0 ||
      slippageBps > 10_000 ||
      !isBoundedLabel(input.source.chainName) ||
      !isBoundedLabel(input.keyDomainId, 512) ||
      !isBoundedLabel(input.accountId, 512) ||
      (input.requestId !== undefined && !isBoundedLabel(input.requestId, 160))
    )
      throw new Error('External Shield deposit request is invalid')
    const destination = input.destination
    if (
      destination &&
      (minimumMode ||
        destination.protocolAssetId === input.source.protocolAssetId ||
        !this.options.assets.get(destination.assetId) ||
        !this.options.assetMappings.some(
          mapping =>
            mapping.assetId === destination.assetId &&
            mapping.protocolAssetId === destination.protocolAssetId
        ))
    )
      throw new Error('External Shield deposit destination is invalid')
    const catalog = this.options.getProtocolTokens?.() ?? this.options.protocolTokens
    const token = catalog?.find(item => item.assetId === input.source.protocolAssetId)
    if (catalog) {
      const blockchain = token?.blockchain.trim().toLowerCase()
      const tokenChainId =
        blockchain === undefined
          ? null
          : ['zec', 'zcash'].includes(blockchain)
            ? getZcashChainId(this.options.network)
            : ['sol', 'solana'].includes(blockchain)
              ? isSolana
                ? chain.id
                : null
              : resolveIntentsEvmChainId(token!.blockchain, this.options.evmNetworks)
      if (tokenChainId !== chain.id || token?.decimals !== asset.metadata.decimals) {
        throw new Error('External Shield deposit asset catalog changed')
      }
    }
    if (isSolana) {
      if (
        !isValidExternalRecipient(input.refundAddress, chain.id, input.network) ||
        !(await this.options.isOwnSolanaAddress?.(input, input.refundAddress))
      ) {
        throw new Error('External Shield deposit refund address is invalid')
      }
    } else if (isZcash) {
      const active = this.options.getNativeZecActiveAccount?.()
      if (
        parseZcashAddress(input.refundAddress, input.network).scheme !==
          'zcash-transparent-p2pkh' ||
        active?.network !== input.network ||
        active.walletId !== input.keyDomainId ||
        active.accountId !== input.accountId ||
        !active.refundAddresses.includes(input.refundAddress)
      ) {
        throw new Error('External Shield deposit requires a transparent Zcash refund address')
      }
    } else if (!isAddress(input.refundAddress) || /^0x0{40}$/i.test(input.refundAddress)) {
      throw new Error('External Shield deposit refund address is invalid')
    }
    setStage('account')
    const identity =
      chain.namespace === 'eip155'
        ? await this.options.signer.resolveIdentity(chain.id)
        : await this.resolveShieldAccountIdentity()
    const identityChain = identity.context.chainAccount.scope.chainId
    if (
      identity.context.chainAccount.scope.keyDomainId !== input.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== input.accountId
    ) {
      throw new Error('External Shield deposit Account changed')
    }
    // Reuse only the open deposit for this exact request id. That covers a retry
    // of the same call. A new Receive click uses a new id and creates a new record.
    const requestId = input.requestId
    const existing = requestId
      ? (await this.options.store.listExternalDeposits()).find(
          record =>
            matchesExternalShieldDepositRequest(record, input, requestId, dappSiteFingerprint) &&
            (record.phase === 'awaiting-payment' || record.phase === 'processing')
        )
      : undefined
    if (existing) {
      if (existing.phase === 'awaiting-payment') {
        assertExternalShieldDepositQuoteFresh(existing, this.now())
      }
      if (
        existing.source.chainId !== input.source.chainId ||
        existing.source.chainName !== input.source.chainName ||
        existing.source.assetId !== input.source.assetId ||
        existing.source.protocolAssetId !== input.source.protocolAssetId ||
        (minimumMode
          ? existing.amountMode !== 'minimum'
          : existing.amountMode === 'minimum' ||
            existing.source.amountRaw !== requestedAmountRaw) ||
        existing.refundAddress !== input.refundAddress ||
        existing.destinationProtocolAssetId !== destination?.protocolAssetId ||
        existing.slippageBps !== slippageBps ||
        existing.signerId !== identity.address
      ) {
        throw new Error('External Shield deposit request ID was reused with different details')
      }
      return existing
    }
    const viewer: OneClickViewer = isZcash
      ? { chainFamily: 'zcash', walletAddress: input.refundAddress, signingMode: 'transparent' }
      : isSolana
        ? { chainFamily: 'solana', walletAddress: input.refundAddress }
        : await this.externalEvmRefundViewer(input, identity)
    const route = externalShieldDepositQuoteRoute({
      protocolAssetId: input.source.protocolAssetId,
      ...(destination ? { destinationProtocolAssetId: destination.protocolAssetId } : {}),
      signerId: identity.address,
      refundAddress: input.refundAddress,
      slippageBps
    })
    setStage('quote')
    const quote = minimumMode
      ? await this.options.api.quoteFlexibleDeposit({
          originAsset: route.originAsset,
          signerId: route.signerId,
          refundTo: route.refundTo,
          viewer,
          slippageBps: route.slippageBps
        })
      : await this.options.api.quote({
          ...route,
          referral: NOIR_RECEIVE_REFERRAL,
          amountRaw: requestedAmountRaw,
          viewer,
          dry: false
        })
    const { amountRaw, expiresAt } = bindExternalShieldDepositQuote({
      quote,
      route,
      requestedAmountRaw,
      isZcash,
      now: this.now()
    })
    if (isSolana && quote.quoteRequest.refundTo !== input.refundAddress) {
      throw new Error('External Shield quote changed its refund address')
    }
    if (isZcash) {
      parseZcashAddress(quote.quote.depositAddress, input.network)
    } else if (isSolana) {
      if (!isValidExternalRecipient(quote.quote.depositAddress, chain.id, input.network)) {
        throw new Error('External Shield quote has an invalid deposit address')
      }
    } else if (
      !isAddress(quote.quote.depositAddress) ||
      /^0x0{40}$/i.test(quote.quote.depositAddress)
    ) {
      throw new Error('External Shield quote has an invalid deposit address')
    }
    if (
      (await this.options.store.listExternalDeposits()).some(
        record =>
          record.network === input.network &&
          record.source.chainId === input.source.chainId &&
          (isZcash || isSolana
            ? record.depositAddress === quote.quote.depositAddress
            : record.depositAddress.toLowerCase() === quote.quote.depositAddress.toLowerCase()) &&
          record.depositMemo === quote.quote.depositMemo
      )
    )
      throw new Error('External Shield service reused a deposit address')
    setStage('account')
    const currentIdentity = await this.options.signer.resolveIdentity(
      parseChainId(identityChain).id
    )
    if (
      currentIdentity.context.chainAccount.scope.keyDomainId !== input.keyDomainId ||
      currentIdentity.context.chainAccount.scope.accountId !== input.accountId ||
      currentIdentity.address !== identity.address ||
      currentIdentity.addressIndex !== identity.addressIndex
    ) {
      throw new Error('External Shield deposit Account changed after quoting')
    }
    setStage('authorization')
    await this.ensureSession(currentIdentity, true, expiresAt)
    if (
      currentIdentity.context.keyDomainSource.kind === 'hardware' &&
      quote.oneClickOrder?.viewer?.chainFamily === 'evm' &&
      quote.oneClickOrder.viewer.walletAddress.toLowerCase() ===
        currentIdentity.address.toLowerCase()
    ) {
      await this.authorizeHardwareOrder(currentIdentity, expiresAt, async () => {
        const signingIdentity = await this.options.signer.resolveIdentity(
          parseChainId(identityChain).id
        )
        if (
          signingIdentity.context.chainAccount.scope.keyDomainId !== input.keyDomainId ||
          signingIdentity.context.chainAccount.scope.accountId !== input.accountId ||
          signingIdentity.address !== currentIdentity.address ||
          signingIdentity.addressIndex !== currentIdentity.addressIndex
        ) {
          throw new Error('External Shield deposit Account changed after authorization')
        }
      })
    }
    setStage('account')
    const activeIdentity = await this.options.signer.resolveIdentity(parseChainId(identityChain).id)
    if (
      activeIdentity.context.chainAccount.scope.keyDomainId !== input.keyDomainId ||
      activeIdentity.context.chainAccount.scope.accountId !== input.accountId ||
      activeIdentity.address !== identity.address ||
      activeIdentity.addressIndex !== identity.addressIndex
    ) {
      throw new Error('External Shield deposit Account changed after authorization')
    }
    const depositId = this.createId()
    const createdAt = this.now()
    if (expiresAt <= createdAt) throw new Error('External Shield quote expired')
    const record: ExternalShieldDeposit = Object.freeze({
      schemaVersion: 1,
      depositId,
      transactionId: `tx:confidential-external:${depositId}`,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      source: Object.freeze({ ...input.source, amountRaw }),
      destinationAssetId: destination?.assetId ?? input.source.assetId,
      ...(destination ? { destinationProtocolAssetId: destination.protocolAssetId } : {}),
      sourceSymbol: token?.symbol ?? asset.metadata.symbol,
      sourceDecimals: asset.metadata.decimals,
      signerId: identity.address,
      depositAddress: quote.quote.depositAddress,
      ...(quote.quote.depositMemo ? { depositMemo: quote.quote.depositMemo } : {}),
      refundAddress: input.refundAddress,
      amountRaw,
      ...(minimumMode ? { amountMode: 'minimum' as const } : {}),
      expectedOutputRaw: quote.quote.amountOut,
      minimumOutputRaw: quote.quote.minAmountOut,
      slippageBps,
      expiresAt,
      phase: 'awaiting-payment',
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(dappSiteFingerprint ? { dappSiteFingerprint } : {}),
      quote,
      createdAt,
      updatedAt: createdAt
    })
    setStage('storage')
    await this.options.store.putExternalDeposit(record)
    await this.scheduleMonitoring()
    return record
  }

  async getExternalDeposit(depositId: string): Promise<ExternalShieldDeposit> {
    const record = await this.options.store.getExternalDeposit(depositId)
    if (!record || record.network !== this.options.network)
      throw new Error('External Shield deposit is unavailable')
    return record
  }

  async listExternalDeposits(
    scope: ExternalShieldDepositScope
  ): Promise<readonly ExternalShieldDeposit[]> {
    if (
      scope.network !== this.options.network ||
      !isBoundedLabel(scope.keyDomainId, 512) ||
      !isBoundedLabel(scope.accountId, 512)
    )
      throw new Error('External Shield deposit scope is invalid')
    return Object.freeze(
      (await this.options.store.listExternalDeposits())
        .filter(
          record =>
            record.network === scope.network &&
            record.keyDomainId === scope.keyDomainId &&
            record.accountId === scope.accountId
        )
        .sort((left, right) => right.createdAt - left.createdAt)
    )
  }

  private async readOwnerStatus(
    scope: ExternalShieldDepositScope,
    order?: OneClickOrder,
    requireAuthorization = false
  ): Promise<ConfidentialStatus | null> {
    if (!order?.viewer) return null
    const value = await this.options.queryOneClickOrderStatus({
      network: scope.network,
      walletId: scope.keyDomainId,
      accountId: scope.accountId,
      requireAuthorization,
      order
    })
    return value === null
      ? null
      : parseConfidentialOneClickStatus(value, order.depositAddress, order.depositMemo)
  }

  private async fetchOneClickDepositStatus(
    record: ExternalShieldDeposit,
    force = false
  ): Promise<ConfidentialStatus | null> {
    const order = record.quote.oneClickOrder
    if (
      !order?.viewer ||
      order.depositAddress !== record.depositAddress ||
      order.depositMemo !== record.depositMemo
    )
      return null
    const key = record.depositId
    const pending = this.oneClickStatusQueries.get(key)
    if (pending) return pending
    const state = this.oneClickStatusState.get(key)
    if (state && this.now() < state.until) {
      if (state.kind === 'backoff')
        throw new ConfidentialFundingApiError('Deposit status polling is in backoff', 429, true)
      if (!force) return state.status
    }

    const operation = this.readOwnerStatus(record, order)
      .then(status => {
        if (status) {
          this.oneClickStatusState.set(key, {
            kind: 'fresh',
            until: this.now() + EXTERNAL_DEPOSIT_STATUS_FRESH_MS,
            status
          })
        }
        return status
      })
      .catch(error => {
        if (retryableFundingError(error)) {
          const previous = this.oneClickStatusState.get(key)
          const backoffMs = Math.min(
            Math.max(
              (previous?.kind === 'backoff'
                ? previous.backoffMs
                : EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS / 2) * 2,
              EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS
            ),
            EXTERNAL_DEPOSIT_STATUS_BACKOFF_MAX_MS
          )
          this.oneClickStatusState.set(key, {
            kind: 'backoff',
            until: this.now() + backoffMs,
            backoffMs
          })
        }
        throw error
      })
      .finally(() => {
        if (this.oneClickStatusQueries.get(key) === operation) {
          this.oneClickStatusQueries.delete(key)
        }
      })
    this.oneClickStatusQueries.set(key, operation)
    return operation
  }

  private async readExternalDepositProviderStatus(
    record: ExternalShieldDeposit,
    force = false
  ): Promise<ConfidentialStatus | null> {
    try {
      return await this.fetchOneClickDepositStatus(record, force)
    } catch (error) {
      if (
        error instanceof ConfidentialFundingApiError &&
        (error.ambiguous || error.status === 429)
      ) {
        return null
      }
      if (retryableFundingError(error)) return null
      throw error
    }
  }

  async refreshExternalDeposit(depositId: string, force = true): Promise<ExternalShieldDeposit> {
    const pending = this.refreshingExternalDeposits.get(depositId)
    if (pending) {
      return force && !pending.force
        ? pending.promise.then(
            () => this.refreshExternalDeposit(depositId, true),
            () => this.refreshExternalDeposit(depositId, true)
          )
        : pending.promise
    }
    const operation = this.refreshExternalDepositExclusive(depositId, force).finally(() => {
      if (this.refreshingExternalDeposits.get(depositId)?.promise === operation) {
        this.refreshingExternalDeposits.delete(depositId)
      }
    })
    this.refreshingExternalDeposits.set(depositId, { promise: operation, force })
    return operation
  }

  private async refreshExternalDepositExclusive(
    depositId: string,
    force: boolean
  ): Promise<ExternalShieldDeposit> {
    let record = await this.getExternalDeposit(depositId)
    if (record.phase === 'ready') {
      if (record.settledOutputRaw === undefined) {
        const status = await this.readExternalDepositProviderStatus(record, force)
        if (!status) {
          await this.scheduleMonitoring()
          return record
        }
        const normalized = normalizeStatus(status.status)
        if (
          (normalized === 'SUCCESS' || normalized === 'COMPLETED') &&
          status.settledAmountOutRaw &&
          isPositiveRaw(status.settledAmountOutRaw)
        ) {
          record = Object.freeze({
            ...record,
            settledOutputRaw: status.settledAmountOutRaw,
            errorStatus:
              status.errorStatus ??
              record.errorStatus ??
              externalDepositSettlementError(status.settledAmountOutRaw, record.minimumOutputRaw),
            updatedAt: this.now()
          })
          await this.options.store.putExternalDeposit(record)
        } else {
          await this.scheduleMonitoring()
        }
      }
      await this.updateExternalDepositGraph(record)
      record = await this.refreshExternalDepositBalance(record)
      await this.markExternalDepositGraphReconciled(record)
      return record
    }
    if (record.phase === 'refunded') {
      if (
        !record.refundTransactionHash &&
        (force || !this.reconciledTerminalExternalDeposits.has(record.depositId))
      ) {
        const status = await this.readExternalDepositProviderStatus(record, force)
        if (status && normalizeStatus(status.status) === 'REFUNDED' && status.transactionHash) {
          record = Object.freeze({ ...record, refundTransactionHash: status.transactionHash })
          await this.options.store.putExternalDeposit(record)
          void this.options.onActivityChanged?.(record).catch(() => {})
        }
      }
      await this.updateExternalDepositGraph(record)
      await this.markExternalDepositGraphReconciled(record)
      return record
    }
    const status = await this.readExternalDepositProviderStatus(record, force)
    if (!status) {
      await this.scheduleMonitoring()
      return record
    }
    const normalized = normalizeStatus(status.status)
    if (
      ![
        'PENDING_DEPOSIT',
        'INCOMPLETE_DEPOSIT',
        'KNOWN_DEPOSIT_TX',
        'PROCESSING',
        'PENDING',
        'SUCCESS',
        'COMPLETED',
        'REFUNDED',
        'FAILED',
        'CANCELLED',
        'EXPIRED'
      ].includes(normalized)
    )
      return record
    const observedPhase: ExternalShieldDeposit['phase'] =
      normalized === 'SUCCESS' || normalized === 'COMPLETED'
        ? 'ready'
        : normalized === 'REFUNDED'
          ? 'refunded'
          : ['FAILED', 'CANCELLED'].includes(normalized)
            ? 'failed'
            : ['PENDING_DEPOSIT', 'INCOMPLETE_DEPOSIT', 'EXPIRED'].includes(normalized)
              ? 'awaiting-payment'
              : 'processing'
    const nextPhase =
      record.phase === 'processing' && observedPhase === 'awaiting-payment'
        ? 'processing'
        : observedPhase
    if (record.phase === 'failed' && nextPhase !== 'refunded') {
      await this.updateExternalDepositGraph(record)
      return record
    }
    const depositedAmountRaw =
      status.depositedAmountRaw !== undefined &&
      (record.depositedAmountRaw === undefined ||
        BigInt(status.depositedAmountRaw) > BigInt(record.depositedAmountRaw))
        ? status.depositedAmountRaw
        : record.depositedAmountRaw
    const newlySettled =
      nextPhase === 'ready' &&
      status.settledAmountOutRaw !== undefined &&
      isPositiveRaw(status.settledAmountOutRaw) &&
      record.settledOutputRaw === undefined
    const errorStatus =
      status.errorStatus ??
      (nextPhase === 'ready'
        ? externalDepositSettlementError(status.settledAmountOutRaw, record.minimumOutputRaw)
        : undefined)
    const fundingObservedAt =
      record.fundingObservedAt ??
      (hasExternalShieldDepositFunding(record) ||
      hasExternalShieldDepositFunding({
        ...record,
        phase: nextPhase,
        providerStatus: normalized,
        depositedAmountRaw
      })
        ? this.now()
        : undefined)
    if (
      nextPhase !== record.phase ||
      errorStatus !== record.errorStatus ||
      depositedAmountRaw !== record.depositedAmountRaw ||
      normalized !== record.providerStatus ||
      fundingObservedAt !== record.fundingObservedAt ||
      newlySettled
    ) {
      record = Object.freeze({
        ...record,
        phase: nextPhase,
        providerStatus: normalized,
        ...(fundingObservedAt !== undefined ? { fundingObservedAt } : {}),
        ...(depositedAmountRaw !== undefined ? { depositedAmountRaw } : {}),
        ...(nextPhase === 'refunded' && status.transactionHash
          ? { refundTransactionHash: status.transactionHash }
          : {}),
        errorStatus,
        ...(nextPhase === 'ready' &&
        status.settledAmountOutRaw &&
        isPositiveRaw(status.settledAmountOutRaw)
          ? { settledOutputRaw: status.settledAmountOutRaw }
          : {}),
        updatedAt: this.now()
      })
      await this.options.store.putExternalDeposit(record)
    }
    await this.updateExternalDepositGraph(record)
    if (record.phase === 'ready') record = await this.refreshExternalDepositBalance(record)
    await this.markExternalDepositGraphReconciled(record)
    if (shouldAutoRefreshExternalShieldDeposit(record, this.now())) await this.scheduleMonitoring()
    if (hasExternalShieldDepositFunding(record))
      void this.options.onActivityChanged?.(record).catch(() => {})
    return record
  }

  private async refreshExternalDepositBalance(
    record: ExternalShieldDeposit
  ): Promise<ExternalShieldDeposit> {
    const key = JSON.stringify([record.network, record.keyDomainId, record.accountId])
    const previous = this.externalBalanceRefreshQueues.get(key) ?? Promise.resolve()
    const result = previous.then(() => this.refreshExternalDepositBalanceExclusive(record))
    const settled = result.then(
      () => undefined,
      () => undefined
    )
    this.externalBalanceRefreshQueues.set(key, settled)
    try {
      return await result
    } finally {
      if (this.externalBalanceRefreshQueues.get(key) === settled) {
        this.externalBalanceRefreshQueues.delete(key)
      }
    }
  }

  private async refreshExternalDepositBalanceExclusive(
    record: ExternalShieldDeposit
  ): Promise<ExternalShieldDeposit> {
    if (record.balanceRefreshedAt !== undefined) return record
    try {
      let session = await this.readUsableSessionForScope(record.keyDomainId, record.accountId)
      if (!session) {
        const chain = parseChainId(record.source.chainId)
        const identity =
          chain.namespace === 'eip155'
            ? await this.options.signer.resolveIdentity(chain.id)
            : await this.resolveShieldAccountIdentity()
        if (
          identity.context.chainAccount.scope.keyDomainId !== record.keyDomainId ||
          identity.context.chainAccount.scope.accountId !== record.accountId ||
          identity.address !== record.signerId
        )
          return record
        if (identity.context.keyDomainSource.kind === 'hardware') return record
        session = await this.ensureSession(identity, true)
      }
      if (!session) return record
      const requestedAt = this.now()
      const balances = await this.options.api.getBalances(session.accessToken)
      await this.options.store.putBalances(
        record.network,
        record.keyDomainId,
        record.accountId,
        balances,
        requestedAt
      )
      const updated: ExternalShieldDeposit = Object.freeze({
        ...record,
        balanceRefreshedAt: this.now(),
        updatedAt: this.now()
      })
      await this.options.store.putExternalDeposit(updated)
      await this.options
        .refreshPortfolio?.({
          keyDomainId: record.keyDomainId,
          accountId: record.accountId,
          chainIds: [
            ...new Set([record.source.chainId, parseAssetId(record.destinationAssetId).chainId])
          ],
          domain: 'confidential',
          balanceUpdated: true
        })
        .catch(() => {})
      return updated
    } catch {
      await this.scheduleMonitoring()
      return record
    }
  }

  private async updateExternalDepositGraph(record: ExternalShieldDeposit): Promise<void> {
    if (!hasExternalShieldDepositFunding(record)) return
    const scope = {
      keyDomainId: parseKeyDomainId(record.keyDomainId),
      accountId: parseAccountId(record.accountId)
    }
    const transactionId = parseTransactionId(record.transactionId)
    if (!(await this.options.repository.get(scope, transactionId))) {
      const result = await this.options.store.withExternalDepositScope(record, () =>
        writeLocalActivity(
          'create',
          this.options.repository,
          createExternalShieldDepositGraph(record)
        )
      )
      if (result.status === 'id-conflict')
        throw new Error('External Shield deposit transaction ID conflicts')
    }
    for (const suffix of ['origin', 'relay', 'destination']) {
      const targetStatus =
        record.phase === 'ready' || (record.phase === 'refunded' && suffix === 'origin')
          ? 'final'
          : record.phase === 'refunded' || record.phase === 'failed'
            ? 'failed'
            : record.phase === 'processing'
              ? 'confirming'
              : 'created'
      if (targetStatus === 'created') continue
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const graph = await this.options.repository.get(scope, transactionId)
        const segment = graph?.segments.find(item => item.id.endsWith(`:${suffix}`))
        const settledAmount =
          suffix === 'destination' && record.phase === 'ready' && record.settledOutputRaw
            ? {
                assetId: parseAssetId(record.destinationAssetId).id,
                amountRaw: record.settledOutputRaw
              }
            : undefined
        if (
          !graph ||
          !segment ||
          (segment.status === targetStatus &&
            (settledAmount === undefined || segment.evidence?.settledAmount !== undefined)) ||
          (segment.status === 'final' && targetStatus !== 'final') ||
          segment.status === 'failed'
        )
          break
        // Release the metadata lock before applying: the committed event awaits observers that reacquire it.
        await this.options.store.withExternalDepositScope(record, async () => {})
        const result = await writeLocalActivity('applySegmentEvent', this.options.repository, {
          scope,
          transactionId,
          segmentId: segment.id,
          event: {
            id: parseTransactionEventId(`event:confidential-external:${crypto.randomUUID()}`),
            status: targetStatus,
            cause: targetStatus === 'failed' ? 'failure' : 'progress',
            observedAt: this.now(),
            ...(settledAmount ? { evidence: { settledAmount } } : {}),
            ...(targetStatus === 'failed'
              ? {
                  failure: {
                    code:
                      record.phase === 'refunded'
                        ? ('refunded' as const)
                        : ('relay-failed' as const),
                    occurredAt: this.now()
                  }
                }
              : {})
          },
          expectedRootRevision: graph.root.revision,
          expectedSegmentRevision: segment.revision
        })
        if (result.status !== 'revision-conflict') break
      }
    }
  }

  private async markExternalDepositGraphReconciled(record: ExternalShieldDeposit): Promise<void> {
    if (
      record.phase !== 'refunded' &&
      (record.phase !== 'ready' ||
        record.balanceRefreshedAt === undefined ||
        record.settledOutputRaw === undefined)
    )
      return
    const graph = await this.options.repository.get(
      {
        keyDomainId: parseKeyDomainId(record.keyDomainId),
        accountId: parseAccountId(record.accountId)
      },
      parseTransactionId(record.transactionId)
    )
    const destination = graph?.segments.find(segment => segment.role === 'destination')
    const reconciled =
      record.phase === 'ready'
        ? graph?.root.status === 'final' &&
          graph.segments.every(segment => segment.status === 'final') &&
          destination?.evidence?.settledAmount?.amountRaw === record.settledOutputRaw
        : graph?.root.status === 'failed' &&
          destination?.status === 'failed' &&
          graph.segments.every(segment => segment.status === 'final' || segment.status === 'failed')
    if (reconciled) this.reconciledTerminalExternalDeposits.add(record.depositId)
    else await this.scheduleMonitoring()
  }

  async preview(value: PrepareConfidentialFundingInput): Promise<ConfidentialFundingPreview>
  async preview(
    value: PrepareConfidentialFundingInput,
    clusterFeeOnly: true
  ): Promise<
    | (NonNullable<ConfidentialFundingReview['sourceNetworkFee']> &
        NonNullable<ConfidentialFundingReview['sourceEvmFee']> & {
          readonly tierMaximumFeeWei?: Partial<Record<'low' | 'standard' | 'fast', string>>
          readonly l1FeeWei?: string
        })
    | null
  >
  async preview(value: PrepareConfidentialFundingInput, clusterFeeOnly = false) {
    const input = this.parseInput(value)
    const allowedPreviewOperations: readonly string[] = clusterFeeOnly
      ? ['cluster', 'deposit', 'swap']
      : ['cluster', 'deposit', 'withdraw', 'swap']
    if (!input.operation || !allowedPreviewOperations.includes(input.operation)) {
      throw new Error('Confidential preview route is invalid')
    }
    const destinationSigningChain = await this.resolveFundingSigningChain(input)
    const sourceSigningChain = input.source.chainId.startsWith('eip155:')
      ? input.source.chainId
      : destinationSigningChain
    const sourceIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    const destinationIdentity = await this.options.signer.resolveIdentity(destinationSigningChain)
    this.assertSameAccount(sourceIdentity, destinationIdentity)
    if (
      input.network !== this.options.network ||
      input.keyDomainId !== sourceIdentity.context.chainAccount.scope.keyDomainId ||
      input.accountId !== sourceIdentity.context.chainAccount.scope.accountId
    ) {
      throw new Error('Confidential funding account or network changed')
    }
    if (
      input.operation !== 'deposit' &&
      (input.operation !== 'cluster' || input.sourceDomain === 'shield')
    ) {
      const session = await this.options.store.getSession(
        input.network,
        input.keyDomainId,
        input.accountId
      )
      if (!session || session.expiresAt <= this.now() + SESSION_REFRESH_BUFFER_MS) {
        throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
      }
    }
    if (clusterFeeOnly) {
      return this.previewClusterNetworkFee(input, sourceIdentity, sourceSigningChain)
    }
    if (input.operation === 'cluster') {
      return this.previewCluster(input, sourceIdentity, destinationIdentity, sourceSigningChain)
    }
    if (input.operation === 'deposit') {
      return this.previewDeposit(input, sourceIdentity)
    }
    const recipient =
      input.externalRecipient ??
      (input.destinationDomain === 'private'
        ? requireConfidentialPea(destinationIdentity)
        : destinationIdentity.address)
    const quotedAmount = this.quotedFundingAmount(input)
    const binding = {
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      amountRaw: quotedAmount.amountRaw,
      signerId: sourceIdentity.address,
      recipient,
      depositType: 'CONFIDENTIAL_INTENTS' as const,
      refundType: 'CONFIDENTIAL_INTENTS' as const,
      recipientType:
        input.operation === 'swap'
          ? ('CONFIDENTIAL_INTENTS' as const)
          : ('DESTINATION_CHAIN' as const),
      slippageBps: input.slippageBps,
      swapType: quotedAmount.swapType
    }
    const quote = await this.options.api.quote({
      ...binding,
      referral: withdrawalReferral(input),
      dry: true
    })
    assertConfidentialQuoteBinding(quote, binding, this.now())
    const currentIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    this.assertSameAccount(sourceIdentity, currentIdentity)
    const requestDeadline = Date.parse(String(quote.quoteRequest.deadline ?? ''))
    const expiresAt = Number.isSafeInteger(requestDeadline)
      ? Math.min(quoteDeadline(quote), requestDeadline)
      : quoteDeadline(quote)
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) {
      throw new Error('Confidential quote has expired')
    }
    const appFeeBps = confidentialQuoteAppFeeBps(quote)
    return Object.freeze({
      amountOutRaw: quote.quote.amountOut,
      amountInRaw: quote.quote.amountIn,
      minimumOutputRaw: quote.quote.minAmountOut,
      expiresAt,
      ...(appFeeBps === 0 ? {} : { appFeeBps }),
      ...(validQuoteTimeEstimateSeconds(quote.quote.timeEstimate)
        ? { timeEstimateSeconds: quote.quote.timeEstimate }
        : {})
    })
  }

  private async previewCluster(
    input: ClusterFundingInput,
    sourceIdentity: ConfidentialSigningIdentity,
    destinationIdentity: ConfidentialSigningIdentity,
    sourceSigningChain: ChainId
  ): Promise<ConfidentialFundingPreview> {
    const destinationAddress =
      input.destinationDomain === 'private'
        ? requireConfidentialPea(destinationIdentity)
        : destinationIdentity.address
    const depositQuote =
      input.sourceDomain === 'shield'
        ? undefined
        : await this.clusterDepositQuote(input, sourceIdentity, 'prefetch')
    const previews = await this.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw: depositQuote?.quote.amountOut ?? input.source.amountRaw,
      signerId: sourceIdentity.address,
      recipient: destinationAddress,
      slippageBps: input.slippageBps,
      settlement: 'cluster',
      refundTo: clusterWithdrawRefundTo(
        input.sourceDomain,
        input.destinationDomain,
        destinationAddress
      )
    })
    const currentIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    this.assertSameAccount(sourceIdentity, currentIdentity)
    const expiresAt = Math.min(
      ...(depositQuote ? [quoteDeadline(depositQuote)] : []),
      ...previews.quotes.map(quoteDeadline)
    )
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) {
      throw new Error('Confidential quote has expired')
    }
    const quoteTimes = previews.quotes.map(quote => quote.quote.timeEstimate)
    const validWithdrawTimes = quoteTimes.filter(validQuoteTimeEstimateSeconds)
    const depositTime = depositQuote?.quote.timeEstimate
    const timeEstimateSeconds =
      validWithdrawTimes.length === previews.quotes.length &&
      (!depositQuote || validQuoteTimeEstimateSeconds(depositTime))
        ? (depositTime ?? 0) + Math.max(...validWithdrawTimes)
        : undefined
    return Object.freeze({
      amountOutRaw: previews.quotes
        .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
        .toString(),
      minimumOutputRaw: previews.quotes
        .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
        .toString(),
      expiresAt,
      ...(timeEstimateSeconds !== undefined && validQuoteTimeEstimateSeconds(timeEstimateSeconds)
        ? { timeEstimateSeconds }
        : {}),
      ...(depositQuote?.quote.depositAddress
        ? { depositAddress: depositQuote.quote.depositAddress }
        : {})
    })
  }

  private async previewDeposit(
    input: PrepareConfidentialFundingInput,
    sourceIdentity: ConfidentialSigningIdentity
  ): Promise<ConfidentialFundingPreview> {
    const depositQuote = await this.depositFundingQuote(input, sourceIdentity, 'prefetch')
    const currentIdentity = await this.options.signer.resolveIdentity(
      parseChainId(input.source.chainId).id
    )
    this.assertSameAccount(sourceIdentity, currentIdentity)
    const expiresAt = quoteDeadline(depositQuote)
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) {
      throw new Error('Confidential quote has expired')
    }
    const appFeeBps = confidentialQuoteAppFeeBps(depositQuote)
    return Object.freeze({
      amountOutRaw: depositQuote.quote.amountOut,
      amountInRaw: depositQuote.quote.amountIn,
      minimumOutputRaw: depositQuote.quote.minAmountOut,
      expiresAt,
      depositAddress: depositQuote.quote.depositAddress,
      ...(appFeeBps === 0 ? {} : { appFeeBps }),
      ...(validQuoteTimeEstimateSeconds(depositQuote.quote.timeEstimate)
        ? { timeEstimateSeconds: depositQuote.quote.timeEstimate }
        : {})
    })
  }

  private async previewClusterNetworkFee(
    input: PrepareConfidentialFundingInput,
    identity: ConfidentialSigningIdentity,
    chainId: ChainId
  ): Promise<
    | (NonNullable<ConfidentialFundingReview['sourceNetworkFee']> &
        NonNullable<ConfidentialFundingReview['sourceEvmFee']> & {
          readonly tierMaximumFeeWei?: Partial<Record<'low' | 'standard' | 'fast', string>>
          readonly l1FeeWei?: string
        })
    | null
  > {
    if (input.sourceDomain === 'shield' || !chainId.startsWith('eip155:')) return null
    const feeAsset = this.options.assets.list(chainId).find(entry => entry.asset.kind === 'native')
    if (!feeAsset) return null
    try {
      const rpc = this.requireRpc(chainId)
      const depositAddress =
        input.operation === 'cluster'
          ? (await this.clusterDepositQuote(input as ClusterFundingInput, identity, 'prefetch'))
              .quote.depositAddress
          : input.operation === 'deposit'
            ? (await this.depositFundingQuote(input, identity, 'prefetch')).quote.depositAddress
            : null
      if (!depositAddress) return null
      const fee = await estimateEvmTransferFee({
        chainId,
        chainAccount: identity.context.chainAccount,
        ...(input.sourceDomain === 'private'
          ? {
              executionAccount: {
                kind: 'pea' as const,
                address: requireConfidentialPea(identity),
                addressIndex: identity.addressIndex
              }
            }
          : {}),
        assets: this.options.assets,
        intent: {
          assetId: input.source.assetId,
          recipient: depositAddress,
          amountRaw: input.source.amountRaw
        },
        rpc,
        ...(input.feeSelection ? { feeSelection: input.feeSelection } : { feeTier: input.feeTier }),
        ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
      })
      this.assertSameAccount(identity, await this.options.signer.resolveIdentity(chainId))
      return Object.freeze({
        raw: fee.maximumFeeWei,
        symbol: feeAsset.metadata.symbol,
        decimals: feeAsset.metadata.decimals,
        gasLimit: fee.gasLimit,
        maxFeePerGasWei: fee.maxFeePerGasWei,
        maxPriorityFeePerGasWei: fee.maxPriorityFeePerGasWei,
        ...(fee.gasPriceWei ? { gasPriceWei: fee.gasPriceWei } : {}),
        transactionType: fee.transactionType ?? 'eip1559',
        ...(fee.tierMaximumFeeWei ? { tierMaximumFeeWei: fee.tierMaximumFeeWei } : {}),
        ...(fee.l1FeeWei ? { l1FeeWei: fee.l1FeeWei } : {})
      })
    } catch {
      return null
    }
  }

  private async depositFundingQuote(
    input: PrepareConfidentialFundingInput,
    identity: ConfidentialSigningIdentity,
    mode: 'prefetch' | 'review'
  ): Promise<ConfidentialQuote> {
    const sourceAddress =
      input.sourceDomain === 'private'
        ? requireConfidentialPea(identity).toLowerCase()
        : identity.address
    const binding = {
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.source.protocolAssetId,
      amountRaw: input.source.amountRaw,
      signerId: identity.address,
      refundTo: sourceAddress,
      recipient: identity.address,
      depositType: 'ORIGIN_CHAIN' as const,
      refundType: 'ORIGIN_CHAIN' as const,
      recipientType: 'CONFIDENTIAL_INTENTS' as const,
      slippageBps: input.slippageBps
    }
    const referral = NOIR_RECEIVE_REFERRAL
    const key = await fingerprintConfidentialValue({
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      chainId: input.source.chainId,
      assetId: input.source.assetId,
      sourceDomain: input.sourceDomain,
      destinationDomain: input.destinationDomain,
      addressIndex: identity.addressIndex,
      binding,
      referral
    })
    const validate = (quote: ConfidentialQuote) => {
      assertConfidentialQuoteBinding(quote, binding, this.now())
      if (
        quote.quoteRequest.dry !== false ||
        !isAddress(quote.quote.depositAddress) ||
        /^0x0{40}$/i.test(quote.quote.depositAddress)
      )
        throw new Error('Confidential deposit quote has no destination')
      return quote
    }
    const fetchQuote = () =>
      this.options.api
        .quote({
          ...binding,
          referral,
          dry: false,
          viewer: evmRefundViewer(binding.refundTo, identity)
        })
        .then(validate)
    return this.cachedLiveDepositQuote(key, mode, fetchQuote, validate)
  }

  private async cachedLiveDepositQuote(
    key: string,
    mode: 'prefetch' | 'review',
    fetchQuote: () => Promise<ConfidentialQuote>,
    validate: (quote: ConfidentialQuote) => ConfidentialQuote
  ): Promise<ConfidentialQuote> {
    const cache = this.clusterDepositPrefetches
    for (const [cachedKey, entry] of cache) {
      if (entry.expiresAt <= this.now()) cache.delete(cachedKey)
    }
    const existing = cache.get(key)
    if (existing) {
      try {
        const quote = validate(await existing.quote)
        if (mode === 'review' && cache.get(key) === existing) cache.delete(key)
        return quote
      } catch (error) {
        if (cache.get(key) === existing) cache.delete(key)
        if (mode === 'prefetch') throw error
      }
    }
    if (mode === 'review') return fetchQuote()
    if (cache.size >= MAX_CLUSTER_DEPOSIT_PREFETCHES)
      throw new Error('Cluster deposit prefetch is busy')
    const entry = { expiresAt: this.now() + CLUSTER_DEPOSIT_PREFETCH_MS, quote: fetchQuote() }
    cache.set(key, entry)
    try {
      const quote = await entry.quote
      entry.expiresAt = Math.min(entry.expiresAt, quoteDeadline(quote))
      return quote
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key)
      throw error
    }
  }

  private async clusterDepositQuote(
    input: ClusterFundingInput,
    identity: ConfidentialSigningIdentity,
    mode: 'prefetch' | 'review'
  ): Promise<ConfidentialQuote> {
    const binding = clusterDepositBinding(input, identity)
    const referral = NOIR_RECEIVE_REFERRAL
    const key = await fingerprintConfidentialValue({
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      chainId: input.source.chainId,
      assetId: input.source.assetId,
      sourceDomain: input.sourceDomain,
      destinationDomain: input.destinationDomain,
      addressIndex: identity.addressIndex,
      binding,
      referral
    })
    const validate = (quote: ConfidentialQuote) => {
      assertConfidentialQuoteBinding(quote, binding, this.now())
      if (
        quote.quoteRequest.dry !== false ||
        !isAddress(quote.quote.depositAddress) ||
        /^0x0{40}$/i.test(quote.quote.depositAddress)
      )
        throw new Error('Confidential deposit quote has no destination')
      return quote
    }
    const fetchQuote = () =>
      this.options.api
        .quote({
          ...binding,
          referral,
          dry: false,
          viewer: evmRefundViewer(binding.refundTo, identity)
        })
        .then(validate)
    return this.cachedLiveDepositQuote(key, mode, fetchQuote, validate)
  }

  /** The account's own EVM addresses refund as before; a task leg answers for its own sweep. */
  private async externalEvmRefundViewer(
    input: CreateExternalShieldDepositInput,
    identity: ConfidentialSigningIdentity
  ): Promise<OneClickViewer> {
    try {
      return evmRefundViewer(input.refundAddress, identity)
    } catch (error) {
      if (!(await this.options.isOwnEvmTaskLeg?.(input, input.refundAddress))) throw error
      return { chainFamily: 'evm', walletAddress: input.refundAddress, signingMode: 'private' }
    }
  }

  async prepare(
    value: PrepareConfidentialFundingInput,
    dappSiteFingerprint?: string
  ): Promise<ConfidentialFundingReview> {
    return this.prepareQueue.run(() => this.prepareExclusive(value, dappSiteFingerprint))
  }

  private async prepareExclusive(
    value: PrepareConfidentialFundingInput,
    dappSiteFingerprint?: string
  ): Promise<ConfidentialFundingReview> {
    const input = this.parseInput(value)
    if (
      input.externalRecipient !== undefined &&
      parseChainId(input.destination.chainId).namespace === 'solana' &&
      (input.operation === undefined ||
        !(await this.options.isOwnSolanaAddress?.(input, input.externalRecipient)))
    ) {
      throw new Error('Shield withdrawal recipient is invalid')
    }
    const destinationSigningChain = await this.resolveFundingSigningChain(input)
    const sourceSigningChain = input.source.chainId.startsWith('eip155:')
      ? input.source.chainId
      : destinationSigningChain
    const sourceIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    const destinationIdentity = await this.options.signer.resolveIdentity(destinationSigningChain)
    this.assertSameAccount(sourceIdentity, destinationIdentity)
    if (input.operation !== undefined) {
      if (
        input.network !== this.options.network ||
        input.keyDomainId !== sourceIdentity.context.chainAccount.scope.keyDomainId ||
        input.accountId !== sourceIdentity.context.chainAccount.scope.accountId
      )
        throw new Error('Confidential funding account or network changed')
      return this.reservationQueue.run(() =>
        input.operation === 'cluster'
          ? this.prepareCluster(input, sourceIdentity, destinationIdentity)
          : this.prepareDirect(input, sourceIdentity, destinationIdentity, dappSiteFingerprint)
      )
    }

    const accountPlans = (await this.options.store.listPlans()).filter(
      plan =>
        plan.network === this.options.network &&
        plan.keyDomainId === sourceIdentity.context.chainAccount.scope.keyDomainId &&
        plan.accountId === sourceIdentity.context.chainAccount.scope.accountId
    )
    for (const expired of accountPlans.filter(
      plan => plan.phase === 'prepared' && plan.approvalExpiresAt <= this.now()
    )) {
      if (expired.preparedDeposit) {
        await this.options.signer
          .cancelTransaction({
            identity: sourceIdentity,
            commandId: expired.preparedDeposit.commandId
          })
          .catch(() => {})
      }
      await this.options.store.deletePlan(expired.planId)
    }
    const activePlans = accountPlans.filter(
      plan =>
        !(plan.phase === 'prepared' && plan.approvalExpiresAt <= this.now()) &&
        (!isTerminalPhase(plan.phase) || isRecoverableLocalFailure(plan))
    )
    const dedupKey =
      input.dedupKey ??
      `private-funding:${await fingerprintConfidentialValue({
        source: input.source,
        destination: input.destination,
        slippageBps: input.slippageBps,
        feeTier: input.feeTier,
        feeSelection: input.feeSelection
      })}`
    const sourcePlans = activePlans
      .filter(
        plan =>
          plan.operation === undefined &&
          plan.source.protocolAssetId === input.source.protocolAssetId
      )
      .sort((left, right) => left.createdAt - right.createdAt)
    const duplicate = sourcePlans.find(plan => plan.dedupKey === dedupKey)
    if (duplicate) {
      if (duplicate.phase === 'prepared' || duplicate.phase === 'needs-auth') {
        return reviewFromPlan(duplicate, this.options.assets)
      }
      if (duplicate.phase === 'authorized' && !duplicate.preparedDeposit?.transactionHash) {
        if (duplicate.preparedDeposit) {
          return reviewFromPlan(
            await this.updatePlan(duplicate, { phase: 'prepared' }),
            this.options.assets
          )
        }
        await this.options.store.deletePlan(duplicate.planId)
      } else {
        return reviewFromPlan(await this.continuePlan(duplicate.planId), this.options.assets)
      }
    }

    for (const unsigned of sourcePlans.filter(plan => plan.phase === 'prepared')) {
      if (unsigned.preparedDeposit) {
        await this.options.signer
          .cancelTransaction({
            identity: sourceIdentity,
            commandId: unsigned.preparedDeposit.commandId
          })
          .catch(() => {})
      }
      await this.options.store.deletePlan(unsigned.planId)
    }
    let existing = sourcePlans.find(plan => plan.phase !== 'prepared')
    if (existing?.phase === 'authorized' && !existing.preparedDeposit?.transactionHash) {
      if (!existing.preparedDeposit) {
        await this.options.store.deletePlan(existing.planId)
        existing = undefined
      } else {
        existing = await this.updatePlan(existing, { phase: 'prepared' })
      }
    } else if (existing) {
      existing = await this.continuePlan(existing.planId)
    }
    if (existing) {
      console.info('[Confidential Funding] Resuming active source plan', {
        planId: existing.planId,
        phase: existing.phase
      })
      return reviewFromPlan(existing, this.options.assets)
    }

    const session = await this.readUsableSession(sourceIdentity)
    // The approved source is the Main account. Existing Confidential funds are
    // tracked as the baseline and must never replace this transfer's deposit.
    const balances = session
      ? await this.readAndCacheBalances(sourceIdentity, session.accessToken)
      : Object.freeze([])
    const baseline = getConfidentialAvailableForAsset(balances, input.source.protocolAssetId) ?? '0'
    const requiresDeposit = true
    const depositQuote = await this.options.api.quote({
      referral: NOIR_RECEIVE_REFERRAL,
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.source.protocolAssetId,
      amountRaw: input.source.amountRaw,
      signerId: sourceIdentity.address,
      recipient: sourceIdentity.address,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      viewer: evmRefundViewer(sourceIdentity.address, sourceIdentity),
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: input.slippageBps,
      dry: false
    })
    if (!depositQuote.quote.depositAddress) {
      throw new Error('Confidential deposit quote has no destination')
    }
    assertConfidentialQuoteBinding(
      depositQuote,
      {
        originAsset: input.source.protocolAssetId,
        destinationAsset: input.source.protocolAssetId,
        amountRaw: input.source.amountRaw,
        signerId: sourceIdentity.address,
        recipient: sourceIdentity.address,
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        slippageBps: input.slippageBps
      },
      this.now()
    )
    const spendRaw = depositQuote.quote.amountOut
    const previews = await this.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw,
      signerId: sourceIdentity.address,
      recipient: requireConfidentialPea(destinationIdentity),
      slippageBps: input.slippageBps
    })

    const prepared = await buildEvmTransfer({
      chainId: input.source.chainId,
      chainAccount: sourceIdentity.context.chainAccount,
      assets: this.options.assets,
      intent: {
        assetId: input.source.assetId,
        recipient: depositQuote.quote.depositAddress,
        amountRaw: input.source.amountRaw
      },
      rpc: this.requireRpc(input.source.chainId),
      ...(input.feeSelection ? { feeSelection: input.feeSelection } : { feeTier: input.feeTier }),
      ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {})
    })
    const signing = await this.options.signer.prepareTransaction({
      identity: sourceIdentity,
      prepared
    })
    const preparedDeposit: ConfidentialFundingPlan['preparedDeposit'] = Object.freeze({
      ...signing,
      preparedTransfer: prepared
    })

    const planId = input.reservedPlanId ?? this.createId()
    const createdAt = this.now()
    const expectedOutputRaw = previews.quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
      .toString()
    const minimumOutputRaw = previews.quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
      .toString()
    const approvalExpiresAt = Math.min(
      preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER,
      quoteDeadline(depositQuote),
      ...previews.quotes.map(quoteDeadline)
    )
    const approvalFingerprint = await fingerprintConfidentialValue({
      network: this.options.network,
      source: input.source,
      destination: { ...input.destination, address: requireConfidentialPea(destinationIdentity) },
      signerId: sourceIdentity.address,
      splitSourceAmounts: previews.amounts,
      expectedOutputRaw,
      minimumOutputRaw,
      depositAddress: depositQuote.quote.depositAddress,
      depositFingerprint: preparedDeposit.payloadFingerprint,
      expiresAt: approvalExpiresAt
    })
    const plan: ConfidentialFundingPlan = Object.freeze({
      schemaVersion: 1,
      planId,
      network: this.options.network,
      keyDomainId: sourceIdentity.context.chainAccount.scope.keyDomainId,
      accountId: sourceIdentity.context.chainAccount.scope.accountId,
      transactionId: `tx:confidential:${planId}`,
      phase: 'prepared',
      source: Object.freeze({ ...input.source, address: sourceIdentity.address }),
      destination: Object.freeze({
        ...input.destination,
        address: requireConfidentialPea(destinationIdentity)
      }),
      signerId: sourceIdentity.address,
      addressIndex: sourceIdentity.addressIndex,
      slippageBps: input.slippageBps,
      requiresDeposit,
      confidentialBaselineRaw: baseline,
      depositQuote,
      preparedDeposit,
      approvalFingerprint,
      approvalExpiresAt,
      expectedOutputRaw,
      minimumOutputRaw,
      splitSourceAmounts: previews.amounts,
      withdraws: Object.freeze(
        previews.quotes.map((quote, sequence) =>
          Object.freeze({
            sequence,
            sourceAmountRaw: previews.amounts[sequence],
            amountRaw: quote.quote.amountOut,
            depositAddress: '',
            destinationAddress: requireConfidentialPea(destinationIdentity),
            destinationChain: input.destination.chainName,
            token: input.destination.protocolAssetId,
            deadline: quoteDeadline(quote),
            status: 'PREPARED'
          })
        )
      ),
      dedupKey,
      createdAt,
      updatedAt: createdAt
    })
    await this.savePreparedReview(plan, sourceIdentity)
    return reviewFromPlan(plan, this.options.assets)
  }

  private async prepareDirect(
    input: Extract<
      PrepareConfidentialFundingInput,
      { operation: 'deposit' | 'withdraw' | 'swap' | 'confidential-transfer' }
    >,
    sourceIdentity: ConfidentialSigningIdentity,
    destinationIdentity: ConfidentialSigningIdentity,
    dappSiteFingerprint?: string
  ): Promise<ConfidentialFundingReview> {
    const allPlans = (await this.options.store.listPlans()).filter(
      plan =>
        plan.network === input.network &&
        plan.keyDomainId === input.keyDomainId &&
        plan.accountId === input.accountId
    )
    for (const expired of allPlans.filter(
      plan =>
        plan.phase === 'prepared' &&
        plan.approvalExpiresAt <= this.now() &&
        !this.confirmingByPlan.has(plan.planId)
    )) {
      if (expired.preparedDeposit) {
        await this.options.signer
          .cancelTransaction({
            identity: sourceIdentity,
            commandId: expired.preparedDeposit.commandId
          })
          .catch(() => {})
      }
      await this.options.store.deletePlan(expired.planId)
    }
    for (const orphan of allPlans.filter(
      plan => isUnsignedDirectWithdraw(plan) && !this.confirmingByPlan.has(plan.planId)
    ))
      await this.continuePlan(orphan.planId)
    const dedupInput = dappSiteFingerprint
      ? { ...input, dedupKey: `shield-dapp:${dappSiteFingerprint}` }
      : input
    const dedupKey = `shield:${await fingerprintConfidentialValue(dedupInput)}`
    const plans = (await this.options.store.listPlans()).filter(
      plan =>
        plan.network === input.network &&
        plan.keyDomainId === input.keyDomainId &&
        plan.accountId === input.accountId &&
        !(plan.phase === 'prepared' && plan.approvalExpiresAt <= this.now())
    )
    const duplicate = plans.find(
      plan =>
        plan.operation === input.operation &&
        plan.dedupKey === dedupKey &&
        !isTerminalPhase(plan.phase)
    )
    if (duplicate) {
      if (duplicate.dappSiteFingerprint !== dappSiteFingerprint) {
        throw new Error('Shield operation is unavailable')
      }
      return reviewFromPlan(duplicate, this.options.assets)
    }

    const isDeposit = input.operation === 'deposit'
    let baseline = '0'
    if (!isDeposit) {
      const session = await this.readUsableSession(sourceIdentity)
      if (!session) throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
      const balances = await this.readAndCacheBalances(sourceIdentity, session.accessToken)
      baseline = getConfidentialAvailableForAsset(balances, input.source.protocolAssetId) ?? '0'
      this.assertUnreservedBalance(
        plans,
        input.source.protocolAssetId,
        input.source.amountRaw,
        baseline
      )
    }
    const sourceAddress =
      input.sourceDomain === 'private'
        ? requireConfidentialPea(sourceIdentity).toLowerCase()
        : sourceIdentity.address
    const isConfidentialTransfer = input.operation === 'confidential-transfer'
    // Same-chain Shield sends cannot credit the connected account. A different chain can.
    if (
      isConfidentialTransfer &&
      input.confidentialRecipient?.toLowerCase() === sourceIdentity.address.toLowerCase() &&
      input.source.chainId === input.destination.chainId
    ) {
      throw new Error('Shield recipient account is invalid.')
    }
    const destinationAddress = isConfidentialTransfer
      ? input.confidentialRecipient!
      : (input.externalRecipient ??
        (input.destinationDomain === 'private'
          ? requireConfidentialPea(destinationIdentity)
          : destinationIdentity.address))
    const isSwap = input.operation === 'swap'
    const quotedAmount = this.quotedFundingAmount(input)
    const quote = isDeposit
      ? await this.depositFundingQuote(input, sourceIdentity, 'review')
      : await this.options.api.quote({
          originAsset: input.source.protocolAssetId,
          referral: withdrawalReferral(input),
          destinationAsset: input.destination.protocolAssetId,
          amountRaw: quotedAmount.amountRaw,
          signerId: sourceIdentity.address,
          refundType: 'CONFIDENTIAL_INTENTS' as const,
          recipient: destinationAddress,
          depositType: 'CONFIDENTIAL_INTENTS',
          recipientType:
            isSwap || isConfidentialTransfer ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN',
          slippageBps: input.slippageBps,
          swapType: quotedAmount.swapType,
          dry: false
        })
    if (!isDeposit) {
      assertConfidentialQuoteBinding(
        quote,
        {
          originAsset: input.source.protocolAssetId,
          destinationAsset: input.destination.protocolAssetId,
          amountRaw: quotedAmount.amountRaw,
          signerId: sourceIdentity.address,
          recipient: destinationAddress,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType:
            isSwap || isConfidentialTransfer ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN',
          slippageBps: input.slippageBps,
          swapType: quotedAmount.swapType
        },
        this.now()
      )
    }
    if (isDeposit && !quote.quote.depositAddress) {
      throw new Error('Confidential deposit quote has no destination')
    }
    if (!isDeposit && (quote.quoteRequest.dry !== false || !quote.quote.depositAddress)) {
      throw new Error(
        isConfidentialTransfer
          ? 'Shield transfer quote has no active destination'
          : isSwap || input.purpose === 'native-zec-swap'
            ? 'Shield swap quote has no active destination'
            : 'Shield withdraw quote has no active destination'
      )
    }
    const spendRaw =
      quotedAmount.swapType === 'EXACT_OUTPUT' && !isDeposit
        ? quote.quote.amountIn
        : input.source.amountRaw
    if (quotedAmount.swapType === 'EXACT_OUTPUT' && !isDeposit) {
      if (BigInt(spendRaw) < BigInt(input.source.amountRaw)) {
        throw new Error('Confidential quote input does not cover the recipient amount')
      }
      this.assertUnreservedBalance(plans, input.source.protocolAssetId, spendRaw, baseline)
    }

    const prepared = isDeposit
      ? await buildEvmTransfer({
          chainId: parseChainId(input.source.chainId).id,
          chainAccount: sourceIdentity.context.chainAccount,
          ...(input.sourceDomain === 'private'
            ? {
                executionAccount: {
                  kind: 'pea' as const,
                  address: requireConfidentialPea(sourceIdentity),
                  addressIndex: sourceIdentity.addressIndex
                }
              }
            : {}),
          assets: this.options.assets,
          intent: {
            assetId: input.source.assetId,
            recipient: quote.quote.depositAddress,
            amountRaw: input.source.amountRaw
          },
          rpc: this.requireRpc(input.source.chainId),
          ...(input.feeSelection
            ? { feeSelection: input.feeSelection }
            : { feeTier: input.feeTier }),
          ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {})
        })
      : null
    const signing = prepared
      ? await this.options.signer.prepareTransaction({
          identity: sourceIdentity,
          prepared,
          sourceDomain: input.sourceDomain === 'private' ? 'private' : 'public'
        })
      : null
    const preparedDeposit =
      prepared && signing ? Object.freeze({ ...signing, preparedTransfer: prepared }) : undefined
    const createdAt = this.now()
    const planId = input.reservedPlanId ?? this.createId()
    const approvalExpiresAt = Math.min(
      quoteDeadline(quote),
      isDeposit ? Number.MAX_SAFE_INTEGER : Date.parse(String(quote.quoteRequest.deadline ?? '')),
      preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER
    )
    if (!Number.isSafeInteger(approvalExpiresAt) || approvalExpiresAt <= this.now()) {
      throw new Error('Shield quote has expired')
    }
    const draft: ConfidentialFundingPlan = Object.freeze({
      schemaVersion: 1,
      planId,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      operation: input.operation,
      sourceDomain: input.sourceDomain,
      destinationDomain: input.destinationDomain,
      ...(dappSiteFingerprint ? { dappSiteFingerprint } : {}),
      transactionId: `tx:confidential:${planId}`,
      phase: 'prepared',
      source: Object.freeze({
        ...input.source,
        address: isDeposit ? sourceAddress : sourceIdentity.address,
        amountRaw: spendRaw
      }),
      destination: Object.freeze({ ...input.destination, address: destinationAddress }),
      signerId: sourceIdentity.address,
      ...(input.externalRecipient ? { externalRecipient: input.externalRecipient } : {}),
      ...(input.purpose ? { purpose: input.purpose } : {}),
      addressIndex: sourceIdentity.addressIndex,
      slippageBps: input.slippageBps,
      requiresDeposit: isDeposit,
      confidentialBaselineRaw: baseline,
      ...(isDeposit ? { depositQuote: quote, preparedDeposit } : { swapQuote: quote }),
      approvalFingerprint: '0'.repeat(64),
      approvalExpiresAt,
      expectedOutputRaw: quote.quote.amountOut,
      minimumOutputRaw: quote.quote.minAmountOut,
      splitSourceAmounts: Object.freeze(isDeposit ? [] : [spendRaw]),
      withdraws: Object.freeze(
        isDeposit
          ? []
          : [
              {
                sequence: 0,
                sourceAmountRaw: spendRaw,
                amountRaw: quote.quote.amountOut,
                depositAddress: '',
                destinationAddress,
                destinationChain: input.destination.chainName,
                token: input.destination.protocolAssetId,
                deadline: quoteDeadline(quote),
                status: 'PREPARED'
              }
            ]
      ),
      dedupKey,
      createdAt,
      updatedAt: createdAt
    })
    const plan: ConfidentialFundingPlan = Object.freeze({
      ...draft,
      approvalFingerprint: await fingerprintDirectConfidentialApproval(directApprovalIntent(draft))
    })
    await this.savePreparedReview(plan, sourceIdentity)
    return reviewFromPlan(plan, this.options.assets)
  }

  private async prepareCluster(
    input: ClusterFundingInput,
    sourceIdentity: ConfidentialSigningIdentity,
    destinationIdentity: ConfidentialSigningIdentity
  ): Promise<ConfidentialFundingReview> {
    const accountPlans = (await this.options.store.listPlans()).filter(
      plan =>
        plan.network === input.network &&
        plan.keyDomainId === input.keyDomainId &&
        plan.accountId === input.accountId
    )
    const dedupKey = `cluster:${await fingerprintConfidentialValue(input)}`
    const duplicate = accountPlans.find(
      plan =>
        plan.operation === 'cluster' &&
        plan.dedupKey === dedupKey &&
        (!isTerminalPhase(plan.phase) || plan.phase === 'prepared')
    )
    if (duplicate && (duplicate.phase !== 'prepared' || duplicate.approvalExpiresAt > this.now()))
      return reviewFromPlan(duplicate, this.options.assets)

    const requiresDeposit = input.sourceDomain !== 'shield'
    // On-chain funding reads the baseline at confirmation, before broadcasting the deposit.
    let baseline = '0'
    if (!requiresDeposit) {
      const session = await this.readUsableSession(sourceIdentity)
      if (!session) throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
      const balances = await this.readAndCacheBalances(sourceIdentity, session.accessToken)
      baseline = getConfidentialAvailableForAsset(balances, input.source.protocolAssetId) ?? '0'
      this.assertUnreservedBalance(
        accountPlans,
        input.source.protocolAssetId,
        input.source.amountRaw,
        baseline
      )
    }
    const sourceAddress =
      input.sourceDomain === 'private'
        ? requireConfidentialPea(sourceIdentity).toLowerCase()
        : sourceIdentity.address
    const destinationAddress =
      input.destinationDomain === 'private'
        ? requireConfidentialPea(destinationIdentity)
        : destinationIdentity.address
    const depositQuote = requiresDeposit
      ? await this.clusterDepositQuote(input, sourceIdentity, 'review')
      : undefined
    const spendRaw = depositQuote?.quote.amountOut ?? input.source.amountRaw
    const previews = await this.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw,
      signerId: sourceIdentity.address,
      recipient: destinationAddress,
      slippageBps: input.slippageBps,
      settlement: 'cluster',
      refundTo: clusterWithdrawRefundTo(
        input.sourceDomain,
        input.destinationDomain,
        destinationAddress
      )
    })
    const prepared = depositQuote
      ? await buildEvmTransfer({
          chainId: parseChainId(input.source.chainId).id,
          chainAccount: sourceIdentity.context.chainAccount,
          ...(input.sourceDomain === 'private'
            ? {
                executionAccount: {
                  kind: 'pea' as const,
                  address: requireConfidentialPea(sourceIdentity),
                  addressIndex: sourceIdentity.addressIndex
                }
              }
            : {}),
          assets: this.options.assets,
          intent: {
            assetId: input.source.assetId,
            recipient: depositQuote.quote.depositAddress,
            amountRaw: input.source.amountRaw
          },
          rpc: this.requireRpc(input.source.chainId),
          ...(input.feeSelection
            ? { feeSelection: input.feeSelection }
            : { feeTier: input.feeTier }),
          ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {})
        })
      : null
    const signing = prepared
      ? await this.options.signer.prepareTransaction({
          identity: sourceIdentity,
          prepared,
          sourceDomain: input.sourceDomain as 'public' | 'private'
        })
      : null
    const preparedDeposit =
      prepared && signing ? Object.freeze({ ...signing, preparedTransfer: prepared }) : undefined
    const createdAt = this.now()
    const planId = input.reservedPlanId ?? this.createId()
    const expectedOutputRaw = previews.quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
      .toString()
    const minimumOutputRaw = previews.quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
      .toString()
    const approvalExpiresAt = Math.min(
      preparedDeposit?.expiresAt ?? Number.MAX_SAFE_INTEGER,
      depositQuote ? quoteDeadline(depositQuote) : Number.MAX_SAFE_INTEGER,
      ...previews.quotes.map(quoteDeadline)
    )
    const draft: ConfidentialFundingPlan = Object.freeze({
      schemaVersion: 1,
      operation: 'cluster',
      sourceDomain: input.sourceDomain,
      destinationDomain: input.destinationDomain,
      planId,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      transactionId: `tx:confidential:${planId}`,
      phase: 'prepared',
      source: Object.freeze({ ...input.source, address: sourceAddress }),
      destination: Object.freeze({ ...input.destination, address: destinationAddress }),
      signerId: sourceIdentity.address,
      addressIndex: sourceIdentity.addressIndex,
      slippageBps: input.slippageBps,
      requiresDeposit,
      confidentialBaselineRaw: baseline,
      ...(depositQuote && preparedDeposit ? { depositQuote, preparedDeposit } : {}),
      reviewedAppFeesFingerprint: await fingerprintDirectConfidentialApproval(
        previews.quotes.map(readConfidentialQuoteAppFees)
      ),
      approvalFingerprint: '0'.repeat(64),
      approvalExpiresAt,
      expectedOutputRaw,
      minimumOutputRaw,
      splitSourceAmounts: previews.amounts,
      withdraws: Object.freeze(
        previews.quotes.map((quote, sequence) =>
          Object.freeze({
            sequence,
            sourceAmountRaw: previews.amounts[sequence],
            amountRaw: quote.quote.amountOut,
            depositAddress: '',
            destinationAddress,
            destinationChain: input.destination.chainName,
            token: input.destination.protocolAssetId,
            deadline: quoteDeadline(quote),
            status: 'PREPARED'
          })
        )
      ),
      dedupKey,
      createdAt,
      updatedAt: createdAt
    })
    const plan: ConfidentialFundingPlan = Object.freeze({
      ...draft,
      approvalFingerprint: await fingerprintDirectConfidentialApproval(directApprovalIntent(draft))
    })
    await this.savePreparedReview(plan, sourceIdentity)
    return reviewFromPlan(plan, this.options.assets)
  }

  private async savePreparedReview(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): Promise<void> {
    const readGeneration = this.options.getActiveGenerationId
    try {
      await this.options.store.putPlan(plan, async () => {
        if (readGeneration && (await readGeneration()) !== identity.context.generationId) {
          throw new Error('Account changed. Review the transfer again.')
        }
      })
    } catch (error) {
      if (plan.preparedDeposit) {
        await this.options.signer
          .cancelTransaction({ identity, commandId: plan.preparedDeposit.commandId })
          .catch(() => {})
      }
      throw error
    }
  }

  private assertUnreservedBalance(
    plans: readonly ConfidentialFundingPlan[],
    protocolAssetId: string,
    amountRaw: string,
    availableRaw: string,
    excludingPlanId?: string
  ): void {
    const reserved = this.reservedShieldBalances(plans, excludingPlanId).get(protocolAssetId) ?? 0n
    if (BigInt(amountRaw) + reserved > BigInt(availableRaw)) {
      throw new Error('Shield balance is insufficient for this transfer')
    }
  }

  private reservedShieldBalances(
    plans: readonly ConfidentialFundingPlan[],
    excludingPlanId?: string
  ): ReadonlyMap<string, bigint> {
    const reserved = new Map<string, bigint>()
    const now = this.now()
    for (const plan of plans) {
      if (
        plan.planId === excludingPlanId ||
        isTerminalPhase(plan.phase) ||
        (plan.phase === 'prepared' && plan.approvalExpiresAt <= now)
      )
        continue
      const phase = plan.phase === 'needs-auth' ? plan.resumePhase : plan.phase
      if (
        plan.requiresDeposit &&
        (plan.operation !== 'cluster' ||
          (phase !== 'signing-withdraws' && phase !== 'submitting' && phase !== 'processing'))
      )
        continue
      const assetId = plan.source.protocolAssetId
      const amount = plan.requiresDeposit
        ? plan.splitSourceAmounts.reduce((sum, amount) => sum + BigInt(amount), 0n)
        : BigInt(plan.source.amountRaw)
      reserved.set(assetId, (reserved.get(assetId) ?? 0n) + amount)
    }
    return reserved
  }

  async confirm(planId: string, approvalFingerprint: string): Promise<ConfidentialFundingPlan> {
    if (this.cancellingPlans.has(planId)) {
      throw new Error('Confidential funding plan is being cancelled')
    }
    const existing = this.confirmingByPlan.get(planId)
    if (existing) {
      if (existing.fingerprint !== approvalFingerprint) {
        throw new Error('Confidential funding approval does not match the prepared plan')
      }
      return existing.promise
    }
    const diagnostic: { stage: string; failureDetails?: string } = {
      stage: 'approval-validation'
    }
    const operation = this.confirmExclusive(planId, approvalFingerprint, diagnostic)
    this.confirmingByPlan.set(planId, { fingerprint: approvalFingerprint, promise: operation })
    void operation.then(
      plan => {
        if (this.confirmingByPlan.get(planId)?.promise === operation)
          this.confirmingByPlan.delete(planId)
        if (
          (isDirectWithdraw(plan) || plan.operation === 'cluster') &&
          plan.phase === 'authorized' &&
          !plan.requiresDeposit
        ) {
          void this.continuePlan(planId)
        }
      },
      (error: unknown) => {
        if (this.confirmingByPlan.get(planId)?.promise === operation)
          this.confirmingByPlan.delete(planId)
        const reason = diagnostic.failureDetails ?? confirmationFailureDetails(error)
        logger.warn(
          `[Confidential Funding] Confirmation failed stage=${diagnostic.stage} ${reason}`
        )
      }
    )
    return operation
  }

  private async confirmExclusive(
    planId: string,
    approvalFingerprint: string,
    diagnostic: { stage: string; failureDetails?: string }
  ): Promise<ConfidentialFundingPlan> {
    let plan = await this.requirePlan(planId)
    if (
      plan.approvalFingerprint !== approvalFingerprint ||
      !/^[0-9a-f]{64}$/.test(approvalFingerprint)
    ) {
      throw new Error('Confidential funding approval does not match the prepared plan')
    }
    if (
      plan.operation &&
      plan.phase === 'prepared' &&
      (await fingerprintDirectConfidentialApproval(directApprovalIntent(plan))) !==
        approvalFingerprint
    ) {
      throw new Error('Confidential funding approval content changed')
    }
    if (
      (plan.phase !== 'prepared' && plan.phase !== 'needs-auth') ||
      (plan.phase === 'prepared' && plan.approvalExpiresAt <= this.now())
    ) {
      throw new Error('Confidential funding approval is unavailable or expired')
    }
    diagnostic.stage = 'account-validation'
    const identity = await this.requirePlanIdentity(plan)
    const hardware = identity.context.keyDomainSource.kind === 'hardware'
    const resumingUnsigned = plan.phase === 'needs-auth' && isUnsignedDirectWithdraw(plan)
    if (hardware && resumingUnsigned) {
      if (plan.approvalExpiresAt <= this.now()) {
        throw new Error('Confidential funding approval expired. Review the transfer again.')
      }
      if (
        (await fingerprintDirectConfidentialApproval(directApprovalIntent(plan))) !==
        approvalFingerprint
      ) {
        throw new Error('Confidential funding approval content changed')
      }
    }
    if (keepsFrozenConfidentialQuote(plan) && plan.phase === 'prepared') {
      diagnostic.stage = 'quote-validation'
      if (!plan.swapQuote) throw new Error('Shield quote is unavailable')
      if (Date.parse(String(plan.swapQuote.quoteRequest.deadline ?? '')) <= this.now()) {
        throw new Error('Shield quote has expired')
      }
      assertConfidentialQuoteBinding(
        plan.swapQuote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw:
            plan.swapQuote.quoteRequest.swapType === 'EXACT_OUTPUT'
              ? String(plan.swapQuote.quoteRequest.amount)
              : plan.source.amountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: directConfidentialRecipientType(
            plan.purpose === 'native-zec-swap' ? 'withdraw' : plan.operation
          ),
          slippageBps: plan.slippageBps,
          ...(plan.swapQuote.quoteRequest.swapType === 'EXACT_OUTPUT'
            ? { swapType: 'EXACT_OUTPUT' as const }
            : {})
        },
        this.now()
      )
      if (
        plan.swapQuote.quoteRequest.swapType === 'EXACT_OUTPUT' &&
        plan.source.amountRaw !== plan.swapQuote.quote.amountIn
      ) {
        throw new Error('Shield quote input does not match the prepared transfer')
      }
    }
    const approvalExpiresAt =
      plan.phase === 'prepared' || resumingUnsigned ? plan.approvalExpiresAt : undefined
    diagnostic.stage = 'session-authorization'
    await this.ensureSession(identity, true, hardware ? approvalExpiresAt : undefined)
    if (hardware && needsOneClickOwnerStatus(plan)) {
      diagnostic.stage = 'order-status-authorization'
      const reviewed = plan
      const validateReview = async () => {
        const current = await this.requirePlan(planId)
        if (
          current.phase !== reviewed.phase ||
          current.approvalFingerprint !== approvalFingerprint ||
          current.requestFingerprint !== reviewed.requestFingerprint
        ) {
          throw new Error('Confidential funding approval changed. Review again.')
        }
      }
      await this.authorizeHardwareOrder(identity, approvalExpiresAt, validateReview)
      await validateReview()
    }
    diagnostic.stage = 'account-validation'
    await this.requirePlanIdentity(plan)
    diagnostic.stage = 'approval-validation'
    if (hardware && approvalExpiresAt !== undefined && approvalExpiresAt <= this.now()) {
      throw new Error('Confidential funding approval expired. Review the transfer again.')
    }
    if (plan.operation === 'cluster' && (plan.phase === 'prepared' || hardware)) {
      diagnostic.stage = 'history-authorization'
      try {
        await this.ensureOrderHistoryToken(plan, true, approvalExpiresAt)
      } catch (error) {
        if (definitiveHistoryAuthRejection(error)) {
          if (plan.preparedDeposit) {
            await this.options.signer
              .cancelTransaction({ identity, commandId: plan.preparedDeposit.commandId })
              .catch(() => {})
          }
          await this.updatePlan(plan, { phase: 'failed', errorStatus: 'HISTORY_AUTH_REJECTED' })
        }
        throw error
      }
    }
    if (plan.phase === 'needs-auth') {
      diagnostic.stage = 'resume-authorization'
      const resumePhase = plan.resumePhase ?? 'authorized'
      if (hardware && resumePhase === 'signing-withdraws') {
        diagnostic.stage = 'intent-signing'
        plan = await this.signAndFreezeWithdraws(plan, hardware ? approvalExpiresAt : undefined)
        diagnostic.stage = 'monitoring'
        await this.scheduleMonitoring()
        void this.continuePlan(plan.planId)
        return plan
      }
      plan = await this.updatePlan(plan, {
        phase: resumePhase,
        resumePhase: undefined
      })
      void this.continuePlan(plan.planId)
      return plan
    }

    diagnostic.stage = 'funding-preflight'
    plan = await this.reconcileDepositRequirement(plan, identity)
    diagnostic.stage = 'account-validation'
    await this.requirePlanIdentity(plan)
    diagnostic.stage = 'approval-validation'
    if (hardware && plan.approvalExpiresAt <= this.now()) {
      throw new Error('Confidential funding approval expired. Review the transfer again.')
    }
    diagnostic.stage = 'plan-authorization'
    plan = await this.updatePlan(plan, { phase: 'authorized' })

    if (!plan.requiresDeposit) {
      if (isDirectWithdraw(plan) || plan.operation === 'cluster') {
        diagnostic.stage = 'intent-signing'
        plan = await this.updatePlan(plan, { phase: 'signing-withdraws' })
        try {
          plan = await this.signAndFreezeWithdraws(plan, hardware ? approvalExpiresAt : undefined)
        } catch (error) {
          const current = await this.requirePlan(planId)
          if (!current.frozenRequest && !current.withdraws.some(row => row.signedPayload)) {
            await this.updatePlan(current, {
              phase: 'failed',
              errorStatus: 'WITHDRAW_PREPARATION_FAILED'
            })
          } else {
            await this.scheduleMonitoring()
          }
          throw error
        }
        diagnostic.stage = 'monitoring'
        await this.scheduleMonitoring()
        void this.continuePlan(plan.planId)
        return plan
      }
      diagnostic.stage = 'activity-persistence'
      await this.ensureGraph(plan)
      void this.continuePlan(plan.planId)
      return plan
    }
    diagnostic.stage = 'deposit-signing'
    if (!plan.preparedDeposit) throw new Error('Confidential funding deposit was not prepared')
    let signed: Awaited<ReturnType<ConfidentialFundingSigner['confirmTransaction']>>
    try {
      signed = await this.options.signer.confirmTransaction({
        identity,
        commandId: plan.preparedDeposit.commandId,
        preparedTransfer: plan.preparedDeposit.preparedTransfer,
        expiresAt: plan.approvalExpiresAt,
        ...(plan.operation === 'deposit' || plan.operation === 'cluster'
          ? { sourceDomain: plan.sourceDomain as 'public' | 'private' }
          : {})
      })
      if (hardware) {
        await this.requirePlanIdentity(plan)
        if (plan.approvalExpiresAt <= this.now()) {
          throw new Error('Confidential deposit approval expired')
        }
      }
    } catch (error) {
      diagnostic.failureDetails = confirmationFailureDetails(error)
      console.error('[Confidential Funding] Deposit signing failed', error)
      await this.updatePlan(plan, { phase: 'failed', errorStatus: 'DEPOSIT_SIGNING_INTERRUPTED' })
      throw error
    }
    diagnostic.stage = 'signed-deposit-persistence'
    plan = await this.updatePlan(plan, {
      phase: 'deposit-signed',
      preparedDeposit: Object.freeze({
        ...plan.preparedDeposit,
        rawTransaction: signed.rawTransaction,
        transactionHash: signed.transactionHash
      })
    })
    diagnostic.stage = 'activity-persistence'
    await this.ensureGraph(plan)
    try {
      diagnostic.stage = 'deposit-broadcast'
      await broadcastSignedEvmTransaction({
        rawTransaction: signed.rawTransaction,
        expectedTransactionHash: signed.transactionHash,
        rpc: this.requireRpc(plan.source.chainId)
      })
      diagnostic.stage = 'broadcast-persistence'
      plan = await this.updatePlan(plan, { phase: 'deposit-confirming' })
      await this.applyGraphStatus(plan, 'origin', 'broadcast', {
        transactionHash: signed.transactionHash
      })
    } catch (error) {
      diagnostic.failureDetails = confirmationFailureDetails(error)
      console.error(`[Confidential Funding] ${diagnostic.stage} failed`, error)
      await this.scheduleMonitoring()
      throw new Error('Confidential funding deposit is signed and will retry broadcasting')
    }
    diagnostic.stage = 'monitoring'
    await this.scheduleMonitoring()
    void this.continuePlan(plan.planId)
    return plan
  }

  async getPlan(planId: string): Promise<ConfidentialFundingPlan> {
    const plan = await this.requirePlan(planId)
    if (needsRefundObservation(plan)) return this.continuePlan(planId, true)
    return plan
  }

  async assertSpeedUpAllowed(graph: TransactionGraph): Promise<void> {
    const match = /^tx:confidential:([^:]+)$/.exec(graph.root.id)
    const plan = match ? await this.options.store.getPlan(match[1]) : null
    const origin = graph.segments.find(segment => segment.role === 'origin')
    const intent = graph.root.intent
    const quote = plan?.depositQuote
    const preparedDeposit = plan?.preparedDeposit
    const denied = (): never => {
      throw new EvmTransactionError('stale-nonce', 'Shield deposit can no longer be sped up')
    }
    if (
      !plan ||
      plan.network !== this.options.network ||
      graph.root.id !== plan.transactionId ||
      graph.root.scope.keyDomainId !== plan.keyDomainId ||
      graph.root.scope.accountId !== plan.accountId ||
      !plan.requiresDeposit ||
      !['deposit', 'cluster'].includes(plan.operation ?? '') ||
      !['public', 'private'].includes(plan.sourceDomain ?? '') ||
      !(
        ['deposit-confirming', 'deposit-signed'].includes(plan.phase) ||
        (plan.phase === 'needs-auth' &&
          ['deposit-confirming', 'deposit-signed'].includes(plan.resumePhase ?? ''))
      ) ||
      !quote ||
      !preparedDeposit?.transactionHash ||
      origin?.evidence?.transactionHash !== preparedDeposit.transactionHash ||
      !intent?.shield ||
      intent.shield.operation !== plan.operation ||
      intent.shield.sourceDomain !== plan.sourceDomain ||
      !intent.sender ||
      intent.sender.chainId !== plan.source.chainId ||
      !intent.primaryAmount ||
      intent.primaryAmount.assetId !== plan.source.assetId ||
      intent.primaryAmount.amountRaw !== plan.source.amountRaw ||
      !intent.evm?.unsignedTransaction
    ) {
      throw new EvmTransactionError('stale-nonce', 'Shield deposit can no longer be sped up')
    }
    const prepared = parsePreparedEvmTransfer(preparedDeposit.preparedTransfer)
    if (
      prepared.chainId !== plan.source.chainId ||
      prepared.assetId !== plan.source.assetId ||
      prepared.amountRaw !== plan.source.amountRaw ||
      prepared.recipient.toLowerCase() !== quote.quote.depositAddress.toLowerCase() ||
      prepared.from.toLowerCase() !== intent.sender.address.toLowerCase() ||
      prepared.transaction.nonce !== intent.evm.nonce ||
      JSON.stringify(prepared.transaction) !== JSON.stringify(intent.evm.unsignedTransaction) ||
      quoteDeadline(quote) <= this.now()
    ) {
      denied()
    }
  }

  async finalizeRejectedCluster(
    planId: string,
    reason: ClusterRejectionReason
  ): Promise<ConfidentialFundingPlan> {
    if (!isClusterRejectionReason(reason)) throw new Error('Cluster rejection reason is invalid')
    const inFlight = this.continuingByPlan.get(planId)
    if (inFlight) await inFlight
    let plan = await this.requirePlan(planId)
    if (plan.phase === 'failed' && plan.errorStatus === reason) return plan
    this.assertRejectedClusterCanFinalize(plan)
    if (isClusterRejectionReason(plan.errorStatus) && plan.errorStatus !== reason) {
      throw new Error('Cluster rejection reason cannot be changed')
    }
    if (plan.errorStatus !== reason) plan = await this.updatePlan(plan, { errorStatus: reason })
    return this.continuePlan(planId)
  }

  async checkSubmission(planId: string): Promise<ConfidentialFundingPlan> {
    const plan = await this.requirePlan(planId)
    if (!needsConfidentialSubmissionCheck(plan)) {
      throw new Error('This transfer does not need a submission check')
    }
    await this.requirePlanIdentity(plan)
    const signed = plan.withdraws.find(row => normalizeStatus(row.status) === 'SIGNED')
    if (
      signed &&
      !(await this.readStatus(plan, signed.depositAddress, 'before-submit', signed.sequence))
    ) {
      throw new Error('Transfer status is unavailable. Try again later.')
    }
    return this.continuePlan(planId)
  }

  async enrichPortfolio(
    model: PortfolioReadModel,
    refresh: boolean | 'if-stale' = true
  ): Promise<PortfolioReadModel> {
    const snapshot = await this.options.store.getBalanceSnapshot(
      this.options.network,
      model.scope.keyDomainId,
      model.scope.accountId
    )
    const project = async (current: typeof snapshot): Promise<PortfolioReadModel> => {
      const known = current.known ?? current.fresh ?? current.updatedAt > 0
      const balances = known ? current.balances : null
      const tokens = this.options.getProtocolTokens?.() ?? this.options.protocolTokens ?? []
      const managedAssets = (() => {
        if (balances === null) return []
        try {
          return resolveManagedIntentsAssets(tokens, this.options.network, this.options.evmNetworks)
        } catch {
          // A catalog conflict must not hide authenticated balances.
          return []
        }
      })()
      // Solana mappings exist only in builds with Solana, where SOL and Solana USDC can leave Shield.
      const portfolioMappings = filterConfidentialPortfolioMappings(
        this.options.assetMappings,
        this.options.network,
        { solana: true }
      )
      const merged =
        balances === null
          ? model
          : mergeConfidentialBalancesIntoPortfolio(model, portfolioMappings, balances, {
              freshness: current.fresh ? 'fresh' : 'stale',
              updatedAt: current.updatedAt
            })
      const holdings =
        balances === null
          ? Object.freeze({
              status: 'unavailable' as const,
              freshness: 'unavailable' as const,
              updatedAt: 0,
              assets: Object.freeze([])
            })
          : Object.freeze({
              ...buildConfidentialPortfolioView(
                balances,
                tokens,
                managedAssets,
                portfolioMappings,
                this.options.assets
              ),
              freshness: current.fresh ? ('fresh' as const) : ('stale' as const),
              updatedAt: current.updatedAt
            })
      const reserved = holdings.assets.length
        ? this.reservedShieldBalances(
            (await this.options.store.listPlans()).filter(
              plan =>
                plan.network === this.options.network &&
                plan.keyDomainId === model.scope.keyDomainId &&
                plan.accountId === model.scope.accountId
            )
          )
        : new Map<string, bigint>()
      const confidential = Object.freeze({
        ...holdings,
        assets: Object.freeze(
          holdings.assets.map(asset => {
            const remaining =
              BigInt(asset.availableRaw) - (reserved.get(asset.protocolAssetId) ?? 0n)
            return Object.freeze({
              ...asset,
              spendableRaw: (remaining > 0n ? remaining : 0n).toString()
            })
          })
        )
      })
      const projected = projectConfidentialOnlyEvmAssets(
        merged,
        confidential,
        portfolioMappings,
        this.options.assets
      )
      return Object.freeze({ ...projected, confidential })
    }
    if (!refresh || (refresh === 'if-stale' && snapshot.fresh)) return project(snapshot)
    const session = await this.readUsableSessionForScope(
      model.scope.keyDomainId,
      model.scope.accountId
    )
    if (!session) {
      return project(snapshot)
    }
    const identity = await this.resolveShieldAccountIdentity().catch(() => null)
    if (
      !identity ||
      model.scope.keyDomainId !== identity.context.chainAccount.scope.keyDomainId ||
      model.scope.accountId !== identity.context.chainAccount.scope.accountId
    ) {
      return project(snapshot)
    }
    await this.refreshPortfolioBalances(identity, session.accessToken).catch(() => null)
    return project(
      await this.options.store
        .getBalanceSnapshot(this.options.network, model.scope.keyDomainId, model.scope.accountId)
        .catch(() => snapshot)
    )
  }

  async resolveShieldAccountAddress(scope: Readonly<{ keyDomainId: string; accountId: string }>) {
    const identity = await this.resolveShieldAccountIdentity()
    if (
      identity.context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== scope.accountId
    ) {
      throw new Error('Active Wallet Account changed')
    }
    return identity.address
  }

  private async requireConfidentialSession(
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    authorize: boolean,
    allowHardware = true
  ): Promise<Readonly<{ identity: ConfidentialSigningIdentity; session: ConfidentialSession }>> {
    if (scope.network !== this.options.network) throw new Error('Confidential network changed')
    const existingSession = authorize
      ? null
      : await this.readUsableSessionForScope(scope.keyDomainId, scope.accountId)
    if (!authorize && !existingSession) throw new Error('Confidential authorization is required')
    const identity = await this.resolveShieldAccountIdentity()
    if (!allowHardware && identity.context.keyDomainSource.kind === 'hardware') {
      throw new Error('Open Shield in Noir Wallet to use this hardware account')
    }
    if (
      identity.context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== scope.accountId
    )
      throw new Error('Active Wallet Account changed')
    const session = existingSession ?? (await this.ensureSession(identity, authorize))
    if (!session) throw new Error('Confidential authorization is required')
    return Object.freeze({ identity, session })
  }

  async refreshBalances(
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    authorize: boolean,
    notifyPortfolio = false,
    allowHardwareAuthorization = true
  ): Promise<readonly Readonly<{ tokenId: string; available: string; source: string }>[]> {
    const { identity, session } = await this.requireConfidentialSession(
      scope,
      authorize,
      !authorize || allowHardwareAuthorization
    )
    try {
      const balances = await this.refreshPortfolioBalances(identity, session.accessToken)
      if (notifyPortfolio) {
        await this.options
          .refreshPortfolio?.({
            keyDomainId: scope.keyDomainId,
            accountId: scope.accountId,
            chainIds: [],
            domain: 'confidential',
            balanceUpdated: true
          })
          .catch(() => {})
      }
      return balances
    } catch (error) {
      if (error instanceof ConfidentialFundingApiError && error.status === 401) {
        await withMetadataLock(async () => {
          const current = await this.options.store.getSession(
            scope.network,
            scope.keyDomainId,
            scope.accountId
          )
          if (
            current?.accessToken === session.accessToken &&
            current.refreshToken === session.refreshToken &&
            current.expiresAt === session.expiresAt &&
            current.refreshExpiresAt === session.refreshExpiresAt
          )
            await this.options.store.deleteSession(
              scope.network,
              scope.keyDomainId,
              scope.accountId
            )
        })
      }
      throw error
    }
  }

  listShieldDappCatalog(): ReturnType<ShieldDappCoordinator['listShieldDappCatalog']> {
    return this.shieldDapp.listShieldDappCatalog()
  }

  quoteShieldDapp(
    ...args: Parameters<ShieldDappCoordinator['quoteShieldDapp']>
  ): ReturnType<ShieldDappCoordinator['quoteShieldDapp']> {
    return this.shieldDapp.quoteShieldDapp(...args)
  }

  prepareShieldDappReceive(
    ...args: Parameters<ShieldDappCoordinator['prepareShieldDappReceive']>
  ): ReturnType<ShieldDappCoordinator['prepareShieldDappReceive']> {
    return this.shieldDapp.prepareShieldDappReceive(...args)
  }

  prepareShieldDappTransfer(
    ...args: Parameters<ShieldDappCoordinator['prepareShieldDappTransfer']>
  ): ReturnType<ShieldDappCoordinator['prepareShieldDappTransfer']> {
    return this.shieldDapp.prepareShieldDappTransfer(...args)
  }

  refreshShieldDappBalances(
    ...args: Parameters<ShieldDappCoordinator['refreshShieldDappBalances']>
  ): ReturnType<ShieldDappCoordinator['refreshShieldDappBalances']> {
    return this.shieldDapp.refreshShieldDappBalances(...args)
  }

  reportStoredShieldDappPlan(
    plan: ConfidentialFundingPlan
  ): ReturnType<ShieldDappCoordinator['reportStoredShieldDappPlan']> {
    return this.shieldDapp.reportStoredShieldDappPlan(plan)
  }

  readShieldDappStatus(
    ...args: Parameters<ShieldDappCoordinator['readShieldDappStatus']>
  ): ReturnType<ShieldDappCoordinator['readShieldDappStatus']> {
    return this.shieldDapp.readShieldDappStatus(...args)
  }

  async quoteShieldDappZcashReceive(
    input: {
      readonly origin: string
      readonly scope: ExternalShieldDepositScope
      readonly operationId: string
      readonly payloadFingerprint: string
    },
    reviewed?: ReviewedShieldZcashDeposit
  ): Promise<ReviewedShieldZcashDeposit> {
    const record = await this.getExternalDeposit(input.operationId)
    if (reviewed) assertReviewedShieldZcashDeposit(record, reviewed)
    const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
    if (
      !matchesExternalShieldDepositRequest(
        record,
        input.scope,
        input.payloadFingerprint,
        siteFingerprint
      ) ||
      record.source.chainId !== getZcashChainId(record.network) ||
      !isExternalShieldDepositAwaitingSubmission(record)
    ) {
      throw new Error('External Shield deposit is unavailable')
    }
    assertExternalShieldDepositQuoteFresh(record, this.now())
    if (!this.options.quoteZcashShieldDeposit) {
      throw new Error('Zcash Shield deposit fee is unavailable')
    }
    const payment = await this.options.quoteZcashShieldDeposit(record)
    if (reviewed && reviewed.accountIndex !== payment.accountIndex) {
      throw new Error('Active Wallet Account changed')
    }
    return payment
  }

  /**
   * Broadcast the confirmed transparent ZEC payment, then keep the deposit in processing
   * while the provider still reports PENDING_DEPOSIT.
   */
  async submitShieldDappZcashReceive(
    input: ShieldZcashSubmission
  ): Promise<ShieldDappOperationReport> {
    const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
    if (input.payment.dappSiteFingerprint !== siteFingerprint) {
      throw new Error('External Shield deposit is unavailable')
    }
    const submissionKey = `${siteFingerprint}:${input.payment.depositId}`
    const pending = this.zcashDepositSubmissions.get(submissionKey)
    if (pending) return pending
    const operation = this.submitShieldDappZcashReceiveExclusive(input).finally(() => {
      if (this.zcashDepositSubmissions.get(submissionKey) === operation) {
        this.zcashDepositSubmissions.delete(submissionKey)
      }
    })
    this.zcashDepositSubmissions.set(submissionKey, operation)
    return operation
  }

  private async submitShieldDappZcashReceiveExclusive(
    input: ShieldZcashSubmission
  ): Promise<ShieldDappOperationReport> {
    const { payment, verifySite } = input
    let record = await this.getExternalDeposit(payment.depositId)
    assertReviewedShieldZcashDeposit(record, payment)
    const statusInput = { origin: input.origin, scope: payment, operationId: payment.depositId }
    if (!isExternalShieldDepositAwaitingSubmission(record)) {
      return this.readShieldDappStatus(statusInput)
    }
    assertExternalShieldDepositQuoteFresh(record, this.now())
    assertShieldZcashDepositDeadline(payment.submissionDeadline, this.now())
    if (!this.options.broadcastZcashShieldDeposit) {
      throw new Error('Zcash Shield deposit broadcast is unavailable')
    }
    let unknownSubmission: Error | undefined
    const { txHash } = await this.options
      .broadcastZcashShieldDeposit(payment, verifySite)
      .catch(error => {
        if (!isTransactionSubmissionUnknown(error)) throw error
        unknownSubmission = error
        return { txHash: error.txId }
      })
    if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
      throw new Error('ZEC deposit payment did not return a transaction id')
    }
    const current = await this.getExternalDeposit(record.depositId)
    assertReviewedShieldZcashDeposit(current, payment)
    if (isExternalShieldDepositAwaitingSubmission(current)) {
      record = Object.freeze({
        ...current,
        phase: 'processing',
        originTxHash: txHash,
        fundingObservedAt: current.fundingObservedAt ?? this.now(),
        updatedAt: this.now()
      })
      await this.options.store.putExternalDeposit(record)
      await this.updateExternalDepositGraph(record)
      void this.options.onActivityChanged?.(record).catch(() => undefined)
    }
    await this.scheduleMonitoring()
    if (unknownSubmission) throw unknownSubmission
    return this.readShieldDappStatus(statusInput)
  }

  private async shieldDepositSourceIsFinal(plan: ConfidentialFundingPlan): Promise<boolean> {
    const graph = await this.options.repository.get(
      {
        keyDomainId: parseKeyDomainId(plan.keyDomainId),
        accountId: parseAccountId(plan.accountId)
      },
      parseTransactionId(plan.transactionId)
    )
    const origin = graph?.segments.find(segment => segment.role === 'origin')
    if (origin?.status !== 'final' || !graph) return false
    const replacementHash = origin.evidence?.replacementTransactionHash
    if (!replacementHash) return true
    const replacements = await this.options.repository.list({
      scope: graph.root.scope,
      chainId: parseChainId(plan.source.chainId).id,
      statuses: ['final'],
      limit: 200
    })
    return replacements.some(
      candidate =>
        candidate.segments.some(segment => segment.evidence?.transactionHash === replacementHash) &&
        isEvmSpeedUpReplacement(graph, candidate)
    )
  }

  private shieldDepositObservationPhase(
    plan: ConfidentialFundingPlan
  ): 'deposit-confirming' | 'deposit-signed' | undefined {
    if (plan.operation !== 'deposit' || !plan.requiresDeposit || !plan.depositQuote)
      return undefined
    const phase = plan.phase === 'needs-auth' ? plan.resumePhase : plan.phase
    return phase === 'deposit-confirming' || phase === 'deposit-signed' ? phase : undefined
  }

  /**
   * Complete a Shield receive from this deposit's provider receipt.
   * The source transaction must already be final, and the balance cache must
   * refresh first so the activity never reports arrival beside a stale balance.
   */
  private async finishArrivedShieldDeposit(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialFundingPlan | null> {
    if (!this.shieldDepositObservationPhase(plan) || !plan.depositQuote) return null
    const status = await this.readStatus(plan, plan.depositQuote.quote.depositAddress, 'deposit')
    const session = await this.readUsableSessionForPlan(plan).catch(() => null)
    const balances = session
      ? await this.readAndCacheBalancesForPlan(plan, session.accessToken).catch(() => null)
      : null
    const settledOutputRaw = status?.settledAmountOutRaw
    if (
      balances === null ||
      typeof settledOutputRaw !== 'string' ||
      !shieldDepositHasArrived({
        protocolStatus: status?.status ?? '',
        settledAmountOutRaw: settledOutputRaw,
        minimumOutputRaw: plan.minimumOutputRaw
      }) ||
      !(await this.shieldDepositSourceIsFinal(plan))
    ) {
      return null
    }
    await this.ensureGraph(plan)
    await this.applyGraphStatus(plan, 'relay', 'final')
    const ready = await this.updatePlan(plan, {
      phase: 'ready',
      resumePhase: undefined,
      settledOutputRaw
    })
    await this.options
      .refreshPortfolio?.({
        keyDomainId: ready.keyDomainId,
        accountId: ready.accountId,
        chainIds: [ready.source.chainId],
        domain: 'confidential',
        balanceUpdated: true
      })
      .catch(() => {})
    void this.options
      .refreshPortfolio?.({
        keyDomainId: ready.keyDomainId,
        accountId: ready.accountId,
        chainIds: [ready.source.chainId],
        domain: 'chain'
      })
      .catch(() => {})
    return ready
  }

  async cancel(planId: string): Promise<void> {
    if (this.confirmingByPlan.has(planId) || this.cancellingPlans.has(planId)) {
      throw new Error('Confidential funding confirmation or cancellation is in progress')
    }
    this.cancellingPlans.add(planId)
    try {
      const plan = await this.requirePlan(planId)
      if (plan.phase !== 'prepared') {
        throw new Error('Confidential funding can no longer be cancelled')
      }
      if (plan.preparedDeposit) {
        const identity = await this.requirePlanIdentity(plan)
        await this.options.signer
          .cancelTransaction({ identity, commandId: plan.preparedDeposit.commandId })
          .catch(() => {})
      }
      await this.options.store.deletePlan(planId)
    } finally {
      this.cancellingPlans.delete(planId)
    }
  }

  async resumeAll(): Promise<number> {
    const plans = (await this.options.store.listPlans()).filter(
      plan =>
        plan.network === this.options.network &&
        plan.phase !== 'prepared' &&
        !needsConfidentialSubmissionCheck(plan) &&
        (!isTerminalPhase(plan.phase) ||
          isRecoverableLocalFailure(plan) ||
          needsRefundObservation(plan))
    )
    const results = await Promise.allSettled(plans.map(plan => this.continuePlan(plan.planId)))
    const external = (await this.options.store.listExternalDeposits()).filter(
      record =>
        record.network === this.options.network &&
        (shouldAutoRefreshExternalShieldDeposit(record, this.now()) ||
          (record.phase === 'ready' &&
            (record.balanceRefreshedAt === undefined || record.settledOutputRaw === undefined)) ||
          ((record.phase === 'ready' || record.phase === 'refunded') &&
            !this.reconciledTerminalExternalDeposits.has(record.depositId)))
    )
    const externalResults = await Promise.allSettled(
      external.map(record => this.refreshExternalDeposit(record.depositId, false))
    )
    if (
      plans.some((_, index) => results[index].status === 'rejected') ||
      external.some((_, index) => externalResults[index].status === 'rejected')
    )
      await this.scheduleMonitoring()
    if (
      externalResults.some(
        result =>
          result.status === 'fulfilled' &&
          (shouldAutoRefreshExternalShieldDeposit(result.value, this.now()) ||
            (result.value.phase === 'ready' &&
              (result.value.balanceRefreshedAt === undefined ||
                result.value.settledOutputRaw === undefined)))
      )
    ) {
      await this.scheduleMonitoring()
    }
    return [...results, ...externalResults].filter(result => result.status === 'fulfilled').length
  }

  async continuePlan(planId: string, refreshRefund = false): Promise<ConfidentialFundingPlan> {
    const existing = this.continuingByPlan.get(planId)
    if (existing) return existing
    const operation = this.continuePlanExclusive(planId, refreshRefund)
      .catch(error => this.handleContinuationError(planId, error))
      .then(async plan => {
        if (needsRefundObservation(plan)) {
          const due =
            (plan.settlementCheckedAt ?? this.now()) + refundStatusCheckInterval(plan, this.now())
          await this.scheduleMonitoring(Math.max(0.1, (due - this.now()) / 60_000))
        }
        return plan
      })
      .finally(() => {
        if (this.continuingByPlan.get(planId) === operation) {
          this.continuingByPlan.delete(planId)
        }
      })
    this.continuingByPlan.set(planId, operation)
    return operation
  }

  private async continuePlanExclusive(
    planId: string,
    refreshRefund: boolean
  ): Promise<ConfidentialFundingPlan> {
    let plan = await this.requirePlan(planId)
    if (isRecoverableLocalFailure(plan)) {
      plan = await this.updatePlan(plan, {
        phase: 'deposit-confirming',
        errorStatus: undefined
      })
    } else if (isTerminalPhase(plan.phase)) {
      return needsRefundObservation(plan) ? this.observeRefund(plan, refreshRefund) : plan
    }
    if (
      plan.requiresDeposit &&
      (plan.phase === 'deposit-signed' ||
        plan.phase === 'deposit-confirming' ||
        (plan.phase === 'needs-auth' &&
          (plan.resumePhase === 'deposit-signed' || plan.resumePhase === 'deposit-confirming')))
    ) {
      await this.ensureGraph(plan)
      const graph = await this.options.repository.get(
        {
          keyDomainId: parseKeyDomainId(plan.keyDomainId),
          accountId: parseAccountId(plan.accountId)
        },
        parseTransactionId(plan.transactionId)
      )
      const origin = graph?.segments.find(segment => segment.role === 'origin')
      if (origin?.status === 'failed' && graph?.root.status === 'failed') {
        const cancelled = origin.failure?.code === 'cancelled'
        if (cancelled || origin.failure?.code === 'dropped') {
          return this.updatePlan(plan, {
            phase: cancelled ? 'cancelled' : 'failed',
            errorStatus: cancelled ? 'DEPOSIT_CANCELLED' : 'DEPOSIT_REPLACED'
          })
        }
      }
    }
    if (isClusterRejectionReason(plan.errorStatus)) return this.finishRejectedCluster(plan)
    if (isUnsignedDirectWithdraw(plan) && !this.confirmingByPlan.has(planId)) {
      if (plan.approvalExpiresAt > this.now()) {
        const identity = await this.requirePlanIdentity(plan).catch(() => null)
        if (identity?.context.keyDomainSource.kind === 'hardware') {
          return plan.phase === 'needs-auth' && plan.resumePhase === 'signing-withdraws'
            ? plan
            : this.updatePlan(plan, { phase: 'needs-auth', resumePhase: 'signing-withdraws' })
        }
      }
      return this.updatePlan(plan, {
        phase: 'failed',
        resumePhase: undefined,
        errorStatus: 'WITHDRAW_SIGNING_INTERRUPTED'
      })
    }
    if (
      plan.phase === 'authorized' &&
      plan.requiresDeposit &&
      !plan.preparedDeposit?.transactionHash
    ) {
      if (this.confirmingByPlan.has(planId)) return plan
      const identity = await this.requirePlanIdentity(plan).catch(() => null)
      if (identity && plan.preparedDeposit) {
        await this.options.signer
          .cancelTransaction({
            identity,
            commandId: plan.preparedDeposit.commandId
          })
          .catch(() => {})
      }
      const failed = await this.updatePlan(plan, {
        phase: 'failed',
        errorStatus: 'DEPOSIT_SIGNING_INTERRUPTED'
      })
      logger.warn('[Confidential Funding] Recovered unsigned deposit stage=deposit-signing')
      return failed
    }
    if (
      (isDirectWithdraw(plan) || plan.operation === 'cluster') &&
      plan.phase === 'signing-withdraws' &&
      this.confirmingByPlan.has(planId)
    )
      return plan
    const settlementPhase = plan.phase === 'needs-auth' ? plan.resumePhase : plan.phase
    const awaitingSettlement =
      (settlementPhase === 'processing' || settlementPhase === 'partial') &&
      plan.operation !== 'deposit' &&
      plan.withdraws.length > 0
    if (plan.phase === 'needs-auth' && !awaitingSettlement) {
      if (!this.shieldDepositObservationPhase(plan)) return plan
      const settled = await this.finishArrivedShieldDeposit(plan)
      if (settled) return settled
      await this.scheduleMonitoring()
      return plan
    }
    const session = await this.readUsableSessionForPlan(plan)
    if (awaitingSettlement && (!session || plan.phase === 'needs-auth')) {
      await this.ensureGraph(plan)
      const observed = await this.refreshSettlement(plan, session?.accessToken, true)
      if (!isTerminalPhase(observed.phase)) await this.scheduleMonitoring()
      return observed
    }
    if (plan.phase === 'needs-auth') return plan
    if (!session) {
      const settled = await this.finishArrivedShieldDeposit(plan)
      if (settled) return settled
      if (this.shieldDepositObservationPhase(plan)) await this.scheduleMonitoring()
      return this.updatePlan(plan, {
        phase: 'needs-auth',
        resumePhase: plan.phase
      })
    }
    if (plan.phase === 'submitting' || plan.phase === 'processing') {
      await this.ensureGraph(plan)
      // A previous attempt can record this after the signed plan was stored but
      // before its activity graph was accepted. Retrying past that point retires it.
      if (plan.errorStatus === 'LOCAL_PROCESSING_FAILED') {
        plan = await this.updatePlan(plan, { errorStatus: undefined })
      }
    }

    if (
      plan.phase === 'deposit-signed' &&
      plan.preparedDeposit?.rawTransaction &&
      plan.preparedDeposit.transactionHash
    ) {
      const replacements = await this.options.repository.list({
        scope: {
          keyDomainId: parseKeyDomainId(plan.keyDomainId),
          accountId: parseAccountId(plan.accountId)
        },
        chainId: parseChainId(plan.source.chainId).id,
        statuses: ['signed', 'broadcast', 'confirming', 'final'],
        limit: 200
      })
      if (
        replacements.some(
          graph =>
            graph.root.relation?.kind === 'replacement-of' &&
            graph.root.relation.transactionId === plan.transactionId
        )
      ) {
        plan = await this.updatePlan(plan, { phase: 'deposit-confirming' })
      }
    }
    if (
      plan.phase === 'deposit-signed' &&
      plan.preparedDeposit?.rawTransaction &&
      plan.preparedDeposit.transactionHash
    ) {
      try {
        await broadcastSignedEvmTransaction({
          rawTransaction: plan.preparedDeposit.rawTransaction,
          expectedTransactionHash: plan.preparedDeposit.transactionHash,
          rpc: this.requireRpc(plan.source.chainId)
        })
      } catch (error) {
        if (!(error instanceof Error && /already known|known transaction/i.test(error.message))) {
          console.error('[Confidential Funding] Deposit broadcast retry failed', error)
          await this.scheduleMonitoring()
          return plan
        }
      }
      const transactionHash = plan.preparedDeposit.transactionHash
      plan = await this.updatePlan(plan, { phase: 'deposit-confirming' })
      await this.applyGraphStatus(plan, 'origin', 'broadcast', {
        transactionHash
      })
    }

    if (plan.requiresDeposit && plan.phase === 'deposit-confirming') {
      const sourceGraph = await this.options.repository.get(
        {
          keyDomainId: parseKeyDomainId(plan.keyDomainId),
          accountId: parseAccountId(plan.accountId)
        },
        parseTransactionId(plan.transactionId)
      )
      const sourceOrigin = sourceGraph?.segments.find(segment => segment.role === 'origin')
      const replacementHash = sourceOrigin?.evidence?.replacementTransactionHash
      const transactionHash = replacementHash ?? plan.preparedDeposit?.transactionHash
      if (transactionHash && !replacementHash && sourceOrigin?.status !== 'final') {
        const observation = await observeEvmTransaction(
          transactionHash,
          this.requireRpc(plan.source.chainId)
        ).catch(() => null)
        if (observation) {
          await this.applyEvmObservation(plan, observation)
          if (observation.status === 'failed') {
            return this.updatePlan(plan, { phase: 'failed', errorStatus: 'DEPOSIT_REVERTED' })
          }
        }
      }
      const status = await this.readStatus(plan, plan.depositQuote!.quote.depositAddress, 'deposit')
      if (status?.transactionHash) {
        await this.applyGraphStatus(plan, 'relay', 'confirming', {
          transactionHash: status.transactionHash
        })
      }
      const balances = await this.readAndCacheBalancesForPlan(plan, session.accessToken).catch(
        () => null
      )
      const available =
        getConfidentialAvailableForAsset(balances ?? [], plan.source.protocolAssetId) ?? '0'
      const expectedCredit =
        plan.operation === 'deposit'
          ? BigInt(plan.depositQuote!.quote.amountOut)
          : plan.splitSourceAmounts.reduce((sum, amountRaw) => sum + BigInt(amountRaw), 0n)
      const expectedAvailable = BigInt(plan.confidentialBaselineRaw) + expectedCredit
      const credited = balances !== null && BigInt(available) >= expectedAvailable
      const normalizedStatus = normalizeStatus(status?.status ?? '')
      if (['FAILED', 'REFUNDED', 'EXPIRED', 'CANCELLED'].includes(normalizedStatus)) {
        const phase = phaseForSettlement(
          normalizedStatus === 'REFUNDED'
            ? 'refunded'
            : normalizedStatus === 'EXPIRED'
              ? 'expired'
              : normalizedStatus === 'CANCELLED'
                ? 'cancelled'
                : 'failed'
        )
        await this.applyGraphStatus(
          plan,
          plan.operation === 'deposit' ? 'relay' : 'origin',
          'failed',
          undefined,
          failureCode(normalizedStatus)
        )
        return this.updatePlan(plan, {
          phase,
          ...(status?.errorStatus ? { errorStatus: status.errorStatus } : {})
        })
      }
      if (!(await this.shieldDepositSourceIsFinal(plan))) {
        await this.scheduleMonitoring()
        return plan
      }
      if (plan.operation === 'deposit') {
        if (
          balances === null ||
          !shieldDepositHasArrived({
            protocolStatus: status?.status ?? '',
            settledAmountOutRaw: status?.settledAmountOutRaw,
            minimumOutputRaw: plan.minimumOutputRaw
          })
        ) {
          await this.scheduleMonitoring()
          return plan
        }
        await this.applyGraphStatus(plan, 'relay', 'final')
        const settledOutputRaw =
          status?.settledAmountOutRaw !== undefined &&
          isPositiveRaw(status.settledAmountOutRaw) &&
          isRawAmount(plan.minimumOutputRaw) &&
          BigInt(status.settledAmountOutRaw) >= BigInt(plan.minimumOutputRaw)
            ? status.settledAmountOutRaw
            : undefined
        const ready = await this.updatePlan(plan, {
          phase: 'ready',
          ...(settledOutputRaw === undefined ? {} : { settledOutputRaw })
        })
        await this.options
          .refreshPortfolio?.({
            keyDomainId: ready.keyDomainId,
            accountId: ready.accountId,
            chainIds: [ready.source.chainId],
            domain: 'confidential',
            balanceUpdated: true
          })
          .catch(() => {})
        void this.options
          .refreshPortfolio?.({
            keyDomainId: ready.keyDomainId,
            accountId: ready.accountId,
            chainIds: [ready.source.chainId],
            domain: 'chain'
          })
          .catch(() => {})
        return ready
      }
      const reportedTooLittle =
        status?.amountOutRaw !== undefined && BigInt(status.amountOutRaw) < expectedCredit
      const depositExpired = quoteDeadline(plan.depositQuote!) <= this.now()
      if (
        normalizedStatus === 'SUCCESS' &&
        !credited &&
        (reportedTooLittle || (balances !== null && depositExpired))
      ) {
        await this.applyGraphStatus(plan, 'origin', 'failed', undefined, 'relay-failed')
        return this.updatePlan(plan, {
          phase: 'failed',
          errorStatus: 'DEPOSIT_AMOUNT_TOO_LOW'
        })
      }
      if (!credited || normalizedStatus !== 'SUCCESS') {
        await this.scheduleMonitoring()
        return plan
      }
      if (plan.operation === 'cluster') {
        plan = await this.reservationQueue.run(async () => {
          const active = (await this.options.store.listPlans()).filter(
            other =>
              other.network === plan.network &&
              other.keyDomainId === plan.keyDomainId &&
              other.accountId === plan.accountId
          )
          const spendRaw = plan.splitSourceAmounts
            .reduce((sum, amountRaw) => sum + BigInt(amountRaw), 0n)
            .toString()
          this.assertUnreservedBalance(
            active,
            plan.source.protocolAssetId,
            spendRaw,
            available,
            plan.planId
          )
          return this.updatePlan(plan, { phase: 'signing-withdraws' })
        })
      } else {
        plan = await this.updatePlan(plan, { phase: 'signing-withdraws' })
      }
      await this.applyGraphStatus(plan, 'origin', 'final', { transactionHash })
      await this.applyGraphStatus(plan, 'relay', 'confirming')
    }

    if (!plan.requiresDeposit && plan.phase === 'authorized') {
      await this.ensureGraph(plan)
      await this.applyGraphStatus(plan, 'relay', 'confirming')
      plan = await this.updatePlan(plan, { phase: 'signing-withdraws' })
    }

    if (plan.phase === 'signing-withdraws') {
      const identity = await this.requirePlanIdentity(plan)
      if (identity.context.keyDomainSource.kind === 'hardware') {
        return this.updatePlan(plan, { phase: 'needs-auth', resumePhase: 'signing-withdraws' })
      }
      plan = await this.signAndFreezeWithdraws(plan)
    }
    if (plan.phase === 'submitting')
      plan =
        plan.operation === 'cluster'
          ? await this.recoverOrSubmitCluster(plan)
          : await this.recoverOrSubmit(plan, session.accessToken)
    if (plan.phase === 'processing' || plan.phase === 'partial') {
      plan = await this.refreshSettlement(plan, session.accessToken)
    }
    if (!isTerminalPhase(plan.phase) && !needsConfidentialSubmissionCheck(plan)) {
      await this.scheduleMonitoring()
    }
    return plan
  }

  private quotedFundingAmount(input: PrepareConfidentialFundingInput): {
    readonly amountRaw: string
    readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  } {
    if (input.swapType !== 'EXACT_OUTPUT') {
      return { amountRaw: input.source.amountRaw, swapType: 'EXACT_INPUT' }
    }
    if (input.exactOutputRaw !== undefined) {
      return { amountRaw: input.exactOutputRaw, swapType: 'EXACT_OUTPUT' }
    }
    const source = this.options.assets.get(input.source.assetId)
    const destination = this.options.assets.get(input.destination.assetId)
    if (!source || !destination) throw new Error('Confidential funding asset catalog changed')
    return {
      amountRaw: scaleConfidentialBaseAmount(
        input.source.amountRaw,
        source.metadata.decimals,
        destination.metadata.decimals
      ),
      swapType: 'EXACT_OUTPUT'
    }
  }

  private parseInput(value: PrepareConfidentialFundingInput): PrepareConfidentialFundingInput & {
    readonly source: PrepareConfidentialFundingInput['source'] & {
      readonly chainId: ChainId
    }
    readonly destination: PrepareConfidentialFundingInput['destination'] & {
      readonly chainId: ChainId
    }
  } {
    this.assertOwnZcashFundingRecipient(value)
    const sourceChain = parseChainId(value.source.chainId)
    const destinationChain = parseChainId(value.destination.chainId)
    const zcashChainId = getZcashChainId(this.options.network)
    const shieldSpend =
      value.sourceDomain === 'shield' &&
      (value.operation === 'withdraw' ||
        value.operation === 'swap' ||
        value.operation === 'confidential-transfer')
    const sourceIsEvm = sourceChain.namespace === 'eip155'
    const destinationIsEvm = destinationChain.namespace === 'eip155'
    // Shield pays Solana task legs only as a withdrawal to an explicit recipient: Solana has no
    // account-wide execution address that Shield could fund by default.
    const solanaWithdraw =
      shieldSpend &&
      value.operation === 'withdraw' &&
      value.destinationDomain === 'public' &&
      value.externalRecipient !== undefined &&
      destinationChain.namespace === 'solana'
    const sourceAllowed =
      sourceIsEvm ||
      (shieldSpend && sourceChain.id === zcashChainId) ||
      (solanaWithdraw && sourceChain.namespace === 'solana')
    const destinationAllowed =
      destinationIsEvm ||
      (shieldSpend &&
        value.operation === 'withdraw' &&
        value.destinationDomain === 'public' &&
        destinationChain.id === zcashChainId) ||
      ((value.operation === 'swap' || value.operation === 'confidential-transfer') &&
        value.destinationDomain === 'shield' &&
        destinationChain.id === zcashChainId) ||
      solanaWithdraw
    if (
      !sourceAllowed ||
      !destinationAllowed ||
      (!sourceIsEvm &&
        !destinationIsEvm &&
        !(shieldSpend && destinationChain.id === zcashChainId) &&
        !solanaWithdraw)
    ) {
      throw new Error('Confidential funding requires an EVM signing chain')
    }
    if (
      value.operation !== undefined &&
      (!['deposit', 'withdraw', 'cluster', 'swap', 'confidential-transfer'].includes(
        value.operation
      ) ||
        (value.operation === 'deposit' &&
          (!['public', 'private'].includes(value.sourceDomain ?? '') ||
            value.destinationDomain !== 'shield' ||
            value.source.protocolAssetId !== value.destination.protocolAssetId)) ||
        (value.operation === 'withdraw' &&
          (value.sourceDomain !== 'shield' ||
            !['public', 'private'].includes(value.destinationDomain ?? '') ||
            (value.externalRecipient !== undefined && value.destinationDomain !== 'public'))) ||
        (value.operation === 'swap' &&
          (value.sourceDomain !== 'shield' ||
            value.destinationDomain !== 'shield' ||
            value.source.protocolAssetId === value.destination.protocolAssetId ||
            value.externalRecipient !== undefined)) ||
        (value.operation === 'confidential-transfer' &&
          (value.sourceDomain !== 'shield' ||
            value.destinationDomain !== 'shield' ||
            value.externalRecipient !== undefined ||
            value.purpose !== undefined ||
            typeof value.confidentialRecipient !== 'string' ||
            !isAddress(value.confidentialRecipient) ||
            /^0x0{40}$/i.test(value.confidentialRecipient))) ||
        (value.confidentialRecipient !== undefined &&
          value.operation !== 'confidential-transfer') ||
        (value.operation === 'cluster' &&
          (!['public', 'private', 'shield'].includes(value.sourceDomain ?? '') ||
            !['public', 'private'].includes(value.destinationDomain ?? '') ||
            value.sourceDomain === value.destinationDomain ||
            sourceChain.id !== destinationChain.id ||
            value.source.assetId !== value.destination.assetId ||
            value.source.protocolAssetId !== value.destination.protocolAssetId)) ||
        (value.network !== 'mainnet' && value.network !== 'testnet') ||
        !isBoundedLabel(value.keyDomainId ?? '', 512) ||
        !isBoundedLabel(value.accountId ?? '', 512))
    )
      throw new Error('Confidential funding route is invalid')
    if (
      parseAssetId(value.source.assetId).chainId !== sourceChain.id ||
      parseAssetId(value.destination.assetId).chainId !== destinationChain.id ||
      !this.options.assets.get(value.source.assetId) ||
      !this.options.assets.get(value.destination.assetId) ||
      !this.options.assetMappings.some(
        mapping =>
          mapping.assetId === value.source.assetId &&
          mapping.protocolAssetId === value.source.protocolAssetId
      ) ||
      !this.options.assetMappings.some(
        mapping =>
          mapping.assetId === value.destination.assetId &&
          mapping.protocolAssetId === value.destination.protocolAssetId
      ) ||
      !isPositiveRaw(value.source.amountRaw) ||
      !value.source.protocolAssetId ||
      !value.destination.protocolAssetId ||
      !isBoundedLabel(value.source.chainName) ||
      !isBoundedLabel(value.destination.chainName) ||
      !Number.isSafeInteger(value.slippageBps) ||
      value.slippageBps < 0 ||
      value.slippageBps > 10_000 ||
      (value.feeTier !== undefined && !['low', 'standard', 'fast'].includes(value.feeTier)) ||
      (value.feeSelection !== undefined &&
        (value.feeTier !== undefined || value.sourceDomain === 'shield' || !sourceIsEvm)) ||
      (value.stationPaysGas !== undefined && typeof value.stationPaysGas !== 'boolean') ||
      (value.gasStationBuffer !== undefined && typeof value.gasStationBuffer !== 'boolean') ||
      (value.dedupKey !== undefined && !isBoundedLabel(value.dedupKey, 160)) ||
      (value.swapType !== undefined &&
        (value.operation !== 'withdraw' ||
          value.sourceDomain !== 'shield' ||
          value.destinationDomain !== 'public' ||
          (value.swapType !== 'EXACT_INPUT' && value.swapType !== 'EXACT_OUTPUT'))) ||
      (value.exactOutputRaw !== undefined &&
        (value.swapType !== 'EXACT_OUTPUT' ||
          value.externalRecipient === undefined ||
          !isPositiveRaw(value.exactOutputRaw))) ||
      (value.externalRecipient !== undefined &&
        (value.operation !== 'withdraw' ||
          !isValidExternalRecipient(
            value.externalRecipient,
            destinationChain.id,
            value.network,
            value.purpose
          )))
    ) {
      throw new Error('Confidential funding request is invalid')
    }
    if (!this.hasCurrentFundingAssets(value))
      throw new Error('Confidential funding asset catalog changed')
    return Object.freeze({
      ...(value.operation === undefined
        ? {}
        : {
            network: value.network,
            keyDomainId: value.keyDomainId,
            accountId: value.accountId,
            operation: value.operation,
            sourceDomain: value.sourceDomain,
            destinationDomain: value.destinationDomain
          }),
      source: Object.freeze({
        chainId: sourceChain.id,
        chainName: value.source.chainName,
        assetId: value.source.assetId,
        protocolAssetId: value.source.protocolAssetId,
        amountRaw: value.source.amountRaw
      }),
      destination: Object.freeze({
        chainId: destinationChain.id,
        chainName: value.destination.chainName,
        assetId: value.destination.assetId,
        protocolAssetId: value.destination.protocolAssetId
      }),
      slippageBps: value.slippageBps,
      ...(value.externalRecipient ? { externalRecipient: value.externalRecipient } : {}),
      ...(value.confidentialRecipient
        ? { confidentialRecipient: value.confidentialRecipient }
        : {}),
      ...(value.purpose ? { purpose: value.purpose } : {}),
      ...(value.feeTier ? { feeTier: value.feeTier } : {}),
      ...(value.feeSelection ? { feeSelection: parseEvmFeeSelection(value.feeSelection) } : {}),
      ...(value.stationPaysGas === true ? { stationPaysGas: true } : {}),
      ...(value.gasStationBuffer === true ? { gasStationBuffer: true } : {}),
      ...(value.dedupKey ? { dedupKey: value.dedupKey } : {}),
      ...(value.swapType ? { swapType: value.swapType } : {}),
      ...(value.exactOutputRaw ? { exactOutputRaw: value.exactOutputRaw } : {}),
      ...(typeof value.reservedPlanId === 'string' &&
      /^[a-zA-Z0-9:_-]{1,160}$/.test(value.reservedPlanId)
        ? { reservedPlanId: value.reservedPlanId }
        : {})
    }) as PrepareConfidentialFundingInput & {
      readonly source: PrepareConfidentialFundingInput['source'] & { readonly chainId: ChainId }
      readonly destination: PrepareConfidentialFundingInput['destination'] & {
        readonly chainId: ChainId
      }
    }
  }

  private async prepareWithdrawPreviews(input: {
    readonly sourceAsset: string
    readonly destinationAsset: string
    readonly spendRaw: string
    readonly signerId: string
    readonly recipient: string
    readonly slippageBps: number
    readonly settlement?: 'cluster'
    readonly refundTo?: string
  }): Promise<Readonly<{ amounts: readonly string[]; quotes: readonly ConfidentialQuote[] }>> {
    const attempt = async (count: number) => {
      const amounts = splitConfidentialFundingAmount(input.spendRaw, count)
      const quotes = await Promise.all(
        amounts.map(amountRaw =>
          this.options.api.quote({
            referral: NOIR_SEND_REFERRAL,
            originAsset: input.sourceAsset,
            destinationAsset: input.destinationAsset,
            amountRaw,
            signerId: input.signerId,
            recipient: input.recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: 'DESTINATION_CHAIN',
            slippageBps: input.slippageBps,
            settlement: input.settlement,
            dry: true,
            ...(input.refundTo ? { refundTo: input.refundTo } : {})
          })
        )
      )
      quotes.forEach((quote, index) => {
        assertConfidentialQuoteBinding(
          quote,
          {
            originAsset: input.sourceAsset,
            destinationAsset: input.destinationAsset,
            amountRaw: amounts[index],
            signerId: input.signerId,
            recipient: input.recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: 'DESTINATION_CHAIN',
            slippageBps: input.slippageBps,
            ...(input.refundTo ? { refundTo: input.refundTo } : {})
          },
          this.now()
        )
      })
      return Object.freeze({ amounts, quotes: Object.freeze(quotes) })
    }
    try {
      return await attempt(CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT)
    } catch (error) {
      if (!minimumAmountError(error)) throw error
      try {
        return await attempt(CONFIDENTIAL_WITHDRAW_MIN_COUNT)
      } catch (fallbackError) {
        if (minimumAmountError(fallbackError)) {
          const match = /amount is too low for bridge,?\s*try at least ([0-9]+)/i.exec(
            fallbackError.message
          )
          if (match?.[1]) {
            const minimum = BigInt(match[1]) * BigInt(CONFIDENTIAL_WITHDRAW_MIN_COUNT)
            throw new ConfidentialFundingApiError(
              `Amount is too low for bridge, try at least ${minimum}`,
              fallbackError.status,
              fallbackError.ambiguous,
              fallbackError.businessCode
            )
          }
        }
        throw fallbackError
      }
    }
  }

  private async signAndFreezeWithdraws(
    plan: ConfidentialFundingPlan,
    approvalExpiresAt?: number
  ): Promise<ConfidentialFundingPlan> {
    if (isDirectWithdraw(plan)) return this.signAndFreezeDirectWithdraw(plan, approvalExpiresAt)
    if (plan.operation === 'cluster') return this.signAndFreezeCluster(plan, approvalExpiresAt)
    const quotes = await Promise.all(
      plan.splitSourceAmounts.map(sourceAmountRaw =>
        this.options.api.quote({
          referral: NOIR_SEND_REFERRAL,
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: sourceAmountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps: plan.slippageBps,
          dry: false
        })
      )
    )
    quotes.forEach((quote, sequence) => {
      assertConfidentialQuoteBinding(
        quote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: plan.splitSourceAmounts[sequence],
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps: plan.slippageBps
        },
        this.now()
      )
      if (
        !quote.quote.depositAddress ||
        quote.quote.amountIn !== plan.splitSourceAmounts[sequence]
      ) {
        throw new Error('Confidential withdraw quote does not match the approved batch')
      }
    })
    const formalExpectedRaw = quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n)
      .toString()
    const formalMinimumRaw = quotes
      .reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
      .toString()
    if (
      BigInt(formalExpectedRaw) < BigInt(plan.minimumOutputRaw) ||
      BigInt(formalMinimumRaw) < BigInt(plan.minimumOutputRaw)
    ) {
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
      return this.updatePlan(plan, {
        phase: 'failed',
        errorStatus: 'QUOTE_CHANGED'
      })
    }

    const rows: ConfidentialWithdrawRow[] = []
    const requestRows: ConfidentialWithdrawRequest['withdraws'][number][] = []
    for (let sequence = 0; sequence < plan.splitSourceAmounts.length; sequence += 1) {
      const sourceAmountRaw = plan.splitSourceAmounts[sequence]
      const quote = quotes[sequence]
      const generated = await this.options.api.generateIntent({
        signerId: plan.signerId,
        depositAddress: quote.quote.depositAddress
      })
      const binding = assertConfidentialIntentBinding({
        intent: generated.intent,
        quote,
        signerId: plan.signerId,
        sourceAsset: plan.source.protocolAssetId,
        sourceAmountRaw,
        destinationAsset: plan.destination.protocolAssetId,
        destinationAddress: plan.destination.address
      })
      const signedPayload = await this.options.signer.signMessage({
        identity: await this.requirePlanIdentity(plan),
        chainId: parseChainId(plan.destination.chainId).id,
        payload: binding.payload,
        expiresAt: Math.min(binding.deadline, approvalExpiresAt ?? Infinity)
      })
      const amountRaw = quote.quote.amountOut
      rows.push(
        Object.freeze({
          sequence,
          sourceAmountRaw,
          amountRaw,
          depositAddress: quote.quote.depositAddress,
          ...(quote.oneClickOrder ? { oneClickOrder: quote.oneClickOrder } : {}),
          destinationAddress: plan.destination.address,
          destinationChain: plan.destination.chainName,
          token: plan.destination.protocolAssetId,
          deadline: binding.deadline,
          status: 'SIGNED',
          signedPayload
        })
      )
      requestRows.push(
        Object.freeze({
          amount: amountRaw,
          deposit_address: quote.quote.depositAddress,
          destination_address: plan.destination.address,
          destination_chain: plan.destination.chainName,
          execution_type: 'CONFIDENTIAL_1CLICK' as const,
          sequence,
          signed_payload: signedPayload,
          token: plan.destination.protocolAssetId
        })
      )
    }
    const frozenRequest = normalizeConfidentialWithdrawRequest({
      from_amount: plan.source.amountRaw,
      from_chain: plan.source.chainName,
      from_token: plan.source.protocolAssetId,
      mode: plan.source.protocolAssetId === plan.destination.protocolAssetId ? 'TRANSFER' : 'SWAP',
      signer_id: plan.signerId,
      withdraws: Object.freeze(requestRows)
    })
    const requestFingerprint = await fingerprintConfidentialValue(frozenRequest)
    plan = await this.updatePlan(plan, {
      phase: 'submitting',
      resumePhase: undefined,
      withdraws: Object.freeze(rows),
      frozenRequest,
      requestFingerprint,
      expectedOutputRaw: formalExpectedRaw,
      minimumOutputRaw: formalMinimumRaw
    })
    await this.ensureGraph(plan)
    await this.applyGraphStatus(plan, 'relay', 'confirming')
    for (const row of rows) {
      await this.applyGraphStatus(plan, `withdraw:${row.sequence}`, 'confirming', {
        externalReference: row.depositAddress
      })
    }
    return plan
  }

  private async quoteClusterWithdraws(plan: ConfidentialFundingPlan, slippageBps: number) {
    const refundTo = clusterWithdrawRefundTo(
      plan.sourceDomain,
      plan.destinationDomain,
      plan.destination.address
    )
    const quotes = await Promise.all(
      plan.splitSourceAmounts.map(sourceAmountRaw =>
        this.options.api.quote({
          referral: NOIR_SEND_REFERRAL,
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: sourceAmountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps,
          settlement: 'cluster',
          dry: false,
          ...(refundTo ? { refundTo } : {})
        })
      )
    )
    const depositAddresses = new Set<string>()
    quotes.forEach((quote, sequence) => {
      assertConfidentialQuoteBinding(
        quote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: plan.splitSourceAmounts[sequence],
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: 'DESTINATION_CHAIN',
          slippageBps,
          ...(refundTo ? { refundTo } : {})
        },
        this.now()
      )
      const address = quote.quote.depositAddress.toLowerCase()
      if (!address || depositAddresses.has(address))
        throw new Error('Cluster withdraw quotes must use distinct deposit addresses')
      depositAddresses.add(address)
    })
    if (
      plan.reviewedAppFeesFingerprint &&
      plan.reviewedAppFeesFingerprint !==
        (await fingerprintDirectConfidentialApproval(quotes.map(readConfidentialQuoteAppFees)))
    ) {
      throw new Error('Shield withdraw fees changed. Review the transfer again.')
    }
    return {
      quotes,
      expectedOutput: quotes.reduce((sum, quote) => sum + BigInt(quote.quote.amountOut), 0n),
      minimumOutput: quotes.reduce((sum, quote) => sum + BigInt(quote.quote.minAmountOut), 0n)
    }
  }

  private async signAndFreezeCluster(
    plan: ConfidentialFundingPlan,
    approvalExpiresAt?: number
  ): Promise<ConfidentialFundingPlan> {
    if (plan.frozenRequest) return plan
    const approvedMinimum = BigInt(plan.minimumOutputRaw)
    let batch = await this.quoteClusterWithdraws(plan, plan.slippageBps)
    if (
      plan.requiresDeposit &&
      batch.minimumOutput < approvedMinimum &&
      batch.expectedOutput >= approvedMinimum &&
      batch.expectedOutput > 0n &&
      plan.slippageBps > 0
    ) {
      const affordableSlippageBps = Number(
        ((batch.expectedOutput - approvedMinimum) * 10_000n) / batch.expectedOutput
      )
      batch = await this.quoteClusterWithdraws(
        plan,
        Math.min(affordableSlippageBps, plan.slippageBps - 1)
      )
    }
    if (batch.minimumOutput < approvedMinimum || batch.expectedOutput < approvedMinimum) {
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
      return this.updatePlan(plan, { phase: 'failed', errorStatus: 'QUOTE_CHANGED' })
    }
    const { quotes } = batch
    const bindings = await Promise.all(
      quotes.map(async (quote, sequence) => {
        const generated = await this.options.api.generateIntent({
          signerId: plan.signerId,
          depositAddress: quote.quote.depositAddress
        })
        return assertDirectConfidentialWithdrawIntentBinding({
          intent: generated.intent,
          quote,
          signerId: plan.signerId,
          sourceAsset: plan.source.protocolAssetId,
          sourceAmountRaw: plan.splitSourceAmounts[sequence],
          destinationAsset: plan.destination.protocolAssetId,
          destinationAddress: plan.destination.address,
          now: this.now()
        })
      })
    )
    const nonces = bindings.map(binding => {
      const decoded = JSON.parse(binding.payload) as { nonce: string }
      return decoded.nonce
    })
    if (new Set(nonces).size !== nonces.length)
      throw new Error('Cluster withdraw intents must use distinct nonces')
    const identity = await this.requirePlanIdentity(plan)
    const signedPayloads =
      [] as ConfidentialWithdrawRequest['withdraws'][number]['signed_payload'][]
    for (const binding of bindings) {
      signedPayloads.push(
        await this.options.signer.signMessage({
          identity,
          chainId: parseChainId(plan.destination.chainId).id,
          payload: binding.payload,
          expiresAt: Math.min(binding.deadline, approvalExpiresAt ?? Infinity)
        })
      )
    }
    const rows: ConfidentialWithdrawRow[] = quotes.map((quote, sequence) =>
      Object.freeze({
        sequence,
        sourceAmountRaw: plan.splitSourceAmounts[sequence],
        amountRaw: quote.quote.amountOut,
        depositAddress: quote.quote.depositAddress,
        ...(quote.oneClickOrder ? { oneClickOrder: quote.oneClickOrder } : {}),
        destinationAddress: plan.destination.address,
        destinationChain: plan.destination.chainName,
        token: plan.destination.protocolAssetId,
        deadline: bindings[sequence].deadline,
        status: 'SIGNED',
        signedPayload: signedPayloads[sequence]
      })
    )
    const frozenRequest = normalizeConfidentialWithdrawRequest({
      from_amount: plan.source.amountRaw,
      from_chain: plan.source.chainName,
      from_token: plan.source.protocolAssetId,
      mode: 'TRANSFER',
      signer_id: plan.signerId,
      withdraws: Object.freeze(
        rows.map(row =>
          Object.freeze({
            amount: row.amountRaw,
            deposit_address: row.depositAddress,
            destination_address: row.destinationAddress,
            destination_chain: row.destinationChain,
            execution_type: 'CONFIDENTIAL_1CLICK' as const,
            sequence: row.sequence,
            signed_payload: row.signedPayload!,
            token: row.token
          })
        )
      )
    })
    const requestFingerprint = await fingerprintConfidentialValue(frozenRequest)
    const frozen = await this.updatePlan(plan, {
      phase: 'submitting',
      resumePhase: undefined,
      withdraws: Object.freeze(rows),
      frozenRequest,
      requestFingerprint,
      expectedOutputRaw: batch.expectedOutput.toString(),
      minimumOutputRaw: batch.minimumOutput.toString()
    })
    await this.ensureGraph(frozen)
    await this.applyGraphStatus(frozen, 'relay', 'confirming')
    for (const row of rows)
      await this.applyGraphStatus(frozen, `withdraw:${row.sequence}`, 'confirming', {
        externalReference: row.depositAddress
      })
    return frozen
  }

  private async signAndFreezeDirectWithdraw(
    plan: ConfidentialFundingPlan,
    approvalExpiresAt?: number
  ): Promise<ConfidentialFundingPlan> {
    let row = plan.withdraws[0]
    let formalExpectedOutputRaw = plan.expectedOutputRaw
    let formalMinimumOutputRaw = plan.minimumOutputRaw
    if (!row) throw new Error('Shield withdraw intent is unavailable')
    if (!row.signedPayload) {
      const frozenQuote =
        keepsFrozenConfidentialQuote(plan) && plan.swapQuote?.quoteRequest.dry === false
          ? plan.swapQuote
          : undefined
      if (plan.purpose === 'native-zec-swap' && !frozenQuote) {
        throw new Error('Native ZEC swap quote is unavailable')
      }
      const quote =
        frozenQuote ??
        (await this.options.api.quote({
          referral: withdrawalReferral(plan),
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw: plan.source.amountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: directConfidentialRecipientType(
            plan.purpose === 'native-zec-swap' ? 'withdraw' : plan.operation
          ),
          slippageBps: plan.slippageBps,
          dry: false
        }))
      assertConfidentialQuoteBinding(
        quote,
        {
          originAsset: plan.source.protocolAssetId,
          destinationAsset: plan.destination.protocolAssetId,
          amountRaw:
            frozenQuote?.quoteRequest.swapType === 'EXACT_OUTPUT'
              ? String(frozenQuote.quoteRequest.amount)
              : plan.source.amountRaw,
          signerId: plan.signerId,
          recipient: plan.destination.address,
          depositType: 'CONFIDENTIAL_INTENTS',
          refundType: 'CONFIDENTIAL_INTENTS',
          recipientType: directConfidentialRecipientType(
            plan.purpose === 'native-zec-swap' ? 'withdraw' : plan.operation
          ),
          slippageBps: plan.slippageBps,
          ...(frozenQuote?.quoteRequest.swapType === 'EXACT_OUTPUT'
            ? { swapType: 'EXACT_OUTPUT' as const }
            : {})
        },
        this.now()
      )
      if (
        keepsFrozenConfidentialQuote(plan) &&
        (await fingerprintDirectConfidentialApproval(
          readConfidentialQuoteAppFees(plan.swapQuote)
        )) !== (await fingerprintDirectConfidentialApproval(readConfidentialQuoteAppFees(quote)))
      ) {
        throw new Error('Shield swap fees changed. Review the transfer again.')
      }
      if (
        plan.operation === 'withdraw' &&
        plan.reviewedAppFeesFingerprint &&
        plan.reviewedAppFeesFingerprint !==
          (await fingerprintDirectConfidentialApproval([readConfidentialQuoteAppFees(quote)]))
      ) {
        throw new Error('Shield withdraw fees changed. Review the transfer again.')
      }
      if (
        !quote.quote.depositAddress ||
        BigInt(quote.quote.amountOut) < BigInt(plan.minimumOutputRaw) ||
        BigInt(quote.quote.minAmountOut) < BigInt(plan.minimumOutputRaw)
      )
        throw new Error('Shield withdraw quote changed. Review the transfer again.')
      const generated = await this.options.api.generateIntent({
        signerId: plan.signerId,
        depositAddress: quote.quote.depositAddress
      })
      const binding = assertDirectConfidentialWithdrawIntentBinding({
        intent: generated.intent,
        quote,
        signerId: plan.signerId,
        sourceAsset: plan.source.protocolAssetId,
        sourceAmountRaw: plan.source.amountRaw,
        destinationAsset: plan.destination.protocolAssetId,
        destinationAddress: plan.destination.address,
        now: this.now()
      })
      const identity = await this.requirePlanIdentity(plan)
      const signedPayload = await this.options.signer.signMessage({
        identity,
        chainId: identity.context.chainAccount.scope.chainId,
        payload: binding.payload,
        expiresAt: Math.min(binding.deadline, approvalExpiresAt ?? Infinity)
      })
      row = Object.freeze({
        ...row,
        amountRaw: quote.quote.amountOut,
        depositAddress: quote.quote.depositAddress,
        ...(quote.oneClickOrder ? { oneClickOrder: quote.oneClickOrder } : {}),
        deadline: binding.deadline,
        status: 'SIGNED',
        signedPayload
      })
      formalExpectedOutputRaw = quote.quote.amountOut
      formalMinimumOutputRaw = quote.quote.minAmountOut
    }
    if (row.deadline <= this.now()) {
      throw new Error('Shield withdraw signature expired. Review the transfer again.')
    }
    const frozenRequest = normalizeConfidentialWithdrawRequest({
      from_amount: plan.source.amountRaw,
      from_chain: plan.source.chainName,
      from_token: plan.source.protocolAssetId,
      mode: plan.source.protocolAssetId === plan.destination.protocolAssetId ? 'TRANSFER' : 'SWAP',
      signer_id: plan.signerId,
      withdraws: Object.freeze([
        Object.freeze({
          amount: row.amountRaw,
          deposit_address: row.depositAddress,
          destination_address: plan.destination.address,
          destination_chain: plan.destination.chainName,
          execution_type: 'CONFIDENTIAL_1CLICK' as const,
          sequence: 0,
          signed_payload: row.signedPayload!,
          token: plan.destination.protocolAssetId
        })
      ])
    })
    const requestFingerprint = await fingerprintConfidentialValue(frozenRequest)
    plan = await this.updatePlan(plan, {
      phase: 'submitting',
      resumePhase: undefined,
      withdraws: Object.freeze([row]),
      expectedOutputRaw: formalExpectedOutputRaw,
      minimumOutputRaw: formalMinimumOutputRaw,
      frozenRequest,
      requestFingerprint
    })
    await this.ensureGraph(plan)
    await this.applyGraphStatus(plan, 'relay', 'confirming')
    await this.applyGraphStatus(plan, 'withdraw:0', 'confirming', {
      externalReference: row.depositAddress
    })
    return plan
  }

  private async recoverOrSubmit(
    plan: ConfidentialFundingPlan,
    accessToken: string
  ): Promise<ConfidentialFundingPlan> {
    if (!plan.frozenRequest || !plan.requestFingerprint) {
      throw new Error('Frozen private withdraw request is unavailable')
    }
    const frozenRequest = normalizeConfidentialWithdrawRequest(plan.frozenRequest)
    if ((await fingerprintConfidentialValue(frozenRequest)) !== plan.requestFingerprint) {
      throw new Error('Frozen private withdraw request was modified')
    }
    const shieldIntent = plan.operation === 'swap' || plan.operation === 'confidential-transfer'
    let current = plan
    for (const requestRow of frozenRequest.withdraws) {
      const row = current.withdraws[requestRow.sequence]
      if (!row || normalizeStatus(row.status) !== 'SIGNED') continue

      const priorStatus = await this.readStatus(
        current,
        row.depositAddress,
        'before-submit',
        row.sequence
      )
      if (!priorStatus) {
        if (!needsConfidentialSubmissionCheck(current)) await this.scheduleMonitoring()
        return current
      }
      const prior = normalizeStatus(priorStatus.status)
      let expiredQuote =
        row.errorStatus === INTENT_QUOTE_EXPIRED ||
        (shieldIntent &&
          (prior === 'EXPIRED' ||
            (plan.swapQuote !== undefined && quoteDeadline(plan.swapQuote) <= this.now())))
      let intentHash: string | undefined
      let observedStatus: ConfidentialStatus | null = priorStatus
      if (
        !expiredQuote &&
        (!prior || prior === 'PENDING_DEPOSIT' || prior === 'INCOMPLETE_DEPOSIT') &&
        (!shieldIntent || isUnfundedIntentStatus(priorStatus))
      ) {
        if (row.deadline <= this.now()) {
          if (!needsConfidentialSubmissionCheck(current)) await this.scheduleMonitoring()
          return current
        }
        if (needsConfidentialSubmissionCheck(current)) await this.requirePlanIdentity(current)
        if (
          current.purpose === 'native-zec-swap' &&
          hasTransparentIncludingUnifiedEncoding(current.destination.address, current.network)
        )
          this.assertOwnZcashFundingRecipient(current)
        try {
          const submitted = await this.options.api.submitIntent(
            requestRow.signed_payload,
            accessToken
          )
          intentHash = submitted.intentHash
          observedStatus = null
          console.info('[Confidential Funding] Intent submitted', {
            planId: current.planId,
            phase: current.phase,
            sequence: requestRow.sequence,
            intentHash: submitted.intentHash
          })
        } catch (error) {
          if (authenticationError(error)) throw error
          if (shieldIntent && isIntentQuoteExpiry(error)) {
            expiredQuote = true
            current = await this.updatePlan(current, {
              withdraws: Object.freeze(
                current.withdraws.map(item =>
                  item.sequence === row.sequence
                    ? Object.freeze({ ...item, errorStatus: INTENT_QUOTE_EXPIRED })
                    : item
                )
              )
            })
          }
          observedStatus = await this.readStatus(
            current,
            row.depositAddress,
            'submit-recovery',
            row.sequence
          )
          if (expiredQuote && !observedStatus) return current
          const recoveredStatus = normalizeStatus(observedStatus?.status ?? '')
          if (
            !expiredQuote &&
            (!recoveredStatus ||
              recoveredStatus === 'PENDING_DEPOSIT' ||
              recoveredStatus === 'INCOMPLETE_DEPOSIT')
          ) {
            if (error instanceof ConfidentialFundingApiError && error.ambiguous) {
              await this.scheduleMonitoring()
              return current
            }
            throw error
          }
        }
      }

      const cancelled =
        expiredQuote && observedStatus !== null && isUnfundedIntentStatus(observedStatus)
      const nextRows = current.withdraws.map(item =>
        item.sequence === requestRow.sequence
          ? Object.freeze({
              ...item,
              status: cancelled ? 'CANCELLED' : (observedStatus?.status ?? 'PROCESSING'),
              ...(intentHash ? { intentHash } : {}),
              ...(observedStatus?.transactionHash
                ? { transactionHash: observedStatus.transactionHash }
                : {}),
              ...(cancelled
                ? { errorStatus: INTENT_QUOTE_EXPIRED }
                : observedStatus?.errorStatus
                  ? { errorStatus: observedStatus.errorStatus }
                  : {})
            })
          : item
      )
      current = await this.updatePlan(current, { withdraws: Object.freeze(nextRows) })
    }

    const sanitizedRows = current.withdraws.map(({ signedPayload: _signedPayload, ...row }) =>
      Object.freeze({
        ...row,
        status: normalizeStatus(row.status) === 'SIGNED' ? 'PROCESSING' : row.status
      })
    )
    const processing = await this.updatePlan(current, {
      phase: 'processing',
      orderId: undefined,
      backendStatus: undefined,
      errorStatus: undefined,
      frozenRequest: undefined,
      withdraws: Object.freeze(sanitizedRows)
    })
    if (processing.operation === 'withdraw' && !processing.requiresDeposit) {
      void this.refreshPlanBalance(processing, accessToken).catch(() => {})
    }
    return processing
  }

  private async ensureOrderHistoryToken(
    plan: ConfidentialFundingPlan,
    interactive = false,
    expiresAt?: number
  ): Promise<string> {
    const stored = await this.options.store.getHistorySession(
      plan.network,
      plan.keyDomainId,
      plan.accountId
    )
    if (
      stored &&
      stored.principalType === 'wallet' &&
      stored.queryAddress.toLowerCase() === plan.signerId.toLowerCase() &&
      Date.parse(stored.expiresAt) > this.now() + SESSION_REFRESH_BUFFER_MS
    )
      return stored.token
    const identity = await this.requirePlanIdentity(plan)
    if (!interactive && identity.context.keyDomainSource.kind === 'hardware') {
      throw new Error('Confidential order history authorization is required')
    }
    const challenge = await this.options.api.createOrderAuthChallenge({
      walletAddress: identity.address,
      chainId: parseChainId(plan.source.chainId).reference
    })
    const signed = await this.options.signer.signMessage({
      identity,
      chainId: parseChainId(plan.source.chainId).id,
      payload: challenge.message,
      expiresAt: Math.min(Date.parse(challenge.expiresAt), expiresAt ?? Infinity)
    })
    const token = await this.options.api.authenticateOrderChallenge(challenge, signed)
    await this.options.store.putHistorySession(
      plan.network,
      plan.keyDomainId,
      plan.accountId,
      token
    )
    return token.token
  }

  private matchesClusterOrder(
    plan: ConfidentialFundingPlan,
    order: ConfidentialPrivateOrder
  ): boolean {
    const frozen = plan.frozenRequest
    if (
      !frozen ||
      order.signerId.toLowerCase() !== frozen.signer_id.toLowerCase() ||
      order.mode !== frozen.mode ||
      order.fromAmount !== frozen.from_amount ||
      order.fromChain !== frozen.from_chain ||
      order.fromToken !== frozen.from_token
    )
      return false
    const rows = order.transactions.filter(row => row.transactionType.toUpperCase() === 'WITHDRAW')
    const deposits = order.transactions.filter(
      row => row.transactionType.toUpperCase() === 'DEPOSIT'
    )
    if (
      rows.length !== frozen.withdraws.length ||
      rows.length + deposits.length !== order.transactions.length ||
      deposits.length > (plan.requiresDeposit ? 1 : 0) ||
      (deposits.length === 1 &&
        (deposits[0].amount !== plan.source.amountRaw ||
          deposits[0].depositAddress.toLowerCase() !==
            plan.depositQuote?.quote.depositAddress.toLowerCase()))
    )
      return false
    return frozen.withdraws.every((expected, sequence) => {
      const actual = rows.find(row => row.sequence === sequence)
      return (
        actual?.amount === expected.amount &&
        actual.depositAddress.toLowerCase() === expected.deposit_address.toLowerCase() &&
        actual.destinationAddress.toLowerCase() === expected.destination_address.toLowerCase() &&
        actual.destinationChain === expected.destination_chain &&
        actual.token === expected.token &&
        (actual.executionType === undefined || actual.executionType === expected.execution_type)
      )
    })
  }

  private async findClusterOrder(
    plan: ConfidentialFundingPlan,
    walletToken: string
  ): Promise<ConfidentialPrivateOrder | null> {
    if (plan.orderId) {
      const details = await this.options.api.getPrivateOrderDetails({
        walletToken,
        orderIds: [plan.orderId]
      })
      const match = details.find(order => order.orderId === plan.orderId)
      if (match && !this.matchesClusterOrder(plan, match))
        throw new Error('Cluster order does not match the signed batch')
      return match ?? null
    }
    const matches: ConfidentialPrivateOrder[] = []
    for (let page = 0; page < 20; page += 1) {
      const result = await this.options.api.getPrivateOrders({
        walletToken,
        signerId: plan.signerId,
        limit: 50,
        offset: page * 50
      })
      for (let index = 0; index < result.orders.length; index += 10) {
        const candidates = result.orders
          .slice(index, index + 10)
          .filter(
            order =>
              order.signerId.toLowerCase() === plan.signerId.toLowerCase() &&
              order.fromAmount === plan.source.amountRaw &&
              order.fromToken === plan.source.protocolAssetId
          )
        if (!candidates.length) continue
        const details = await this.options.api.getPrivateOrderDetails({
          walletToken,
          orderIds: candidates.map(order => order.orderId)
        })
        matches.push(...details.filter(order => this.matchesClusterOrder(plan, order)))
      }
      if (!result.hasNextPage) break
    }
    if (matches.length > 1) throw new Error('Multiple Cluster orders match the signed batch')
    return matches[0] ?? null
  }

  private async recoverOrSubmitCluster(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialFundingPlan> {
    if (
      !plan.frozenRequest ||
      !plan.requestFingerprint ||
      (await fingerprintConfidentialValue(
        normalizeConfidentialWithdrawRequest(plan.frozenRequest)
      )) !== plan.requestFingerprint
    )
      throw new Error('Frozen Cluster batch was modified or is unavailable')
    let walletToken: string
    try {
      walletToken = await this.ensureOrderHistoryToken(plan)
    } catch (error) {
      if (plan.batchSubmissionAttemptedAt !== undefined && definitiveHistoryAuthRejection(error)) {
        await this.scheduleMonitoring()
      }
      if (
        plan.batchSubmissionAttemptedAt !== undefined ||
        plan.orderId ||
        !definitiveHistoryAuthRejection(error)
      )
        throw error
      for (const row of plan.withdraws) {
        await this.applyGraphStatus(
          plan,
          `withdraw:${row.sequence}`,
          'failed',
          undefined,
          'relay-failed'
        )
      }
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
      const withdraws = plan.withdraws.map(({ signedPayload: _signedPayload, ...row }) => ({
        ...row,
        status: 'FAILED',
        errorStatus: 'HISTORY_AUTH_REJECTED'
      }))
      return this.updatePlan(plan, {
        phase: 'failed',
        resumePhase: undefined,
        errorStatus: 'HISTORY_AUTH_REJECTED',
        frozenRequest: undefined,
        requestFingerprint: undefined,
        withdraws: Object.freeze(withdraws)
      })
    }
    if (plan.batchSubmissionAttemptedAt === undefined) {
      if (plan.withdraws.some(row => row.deadline <= this.now()))
        throw new Error('Cluster signatures expired before submission. Review the transfer again.')
      plan = await this.updatePlan(plan, { batchSubmissionAttemptedAt: this.now() })
      try {
        const result = await this.options.api.submitWithdraws(plan.frozenRequest!)
        plan = await this.updatePlan(plan, { orderId: result.orderId })
      } catch (error) {
        if (isExplicitAppFeeRejection(error)) {
          plan = await this.updatePlan(plan, { errorStatus: 'APP_FEE_REJECTED_2002' })
          return this.finishRejectedCluster(plan)
        }
        // The request may have reached the service. Recovery only reads order history.
        await this.scheduleMonitoring()
        return plan
      }
    }
    const order = await this.findClusterOrder(plan, walletToken)
    if (!order) {
      await this.scheduleMonitoring()
      return plan
    }
    if (!plan.orderId) plan = await this.updatePlan(plan, { orderId: order.orderId })
    return this.updateClusterOrderObservation(plan, order)
  }

  private assertRejectedClusterCanFinalize(plan: ConfidentialFundingPlan): void {
    if (
      plan.operation !== 'cluster' ||
      (plan.phase !== 'submitting' &&
        !(plan.phase === 'needs-auth' && plan.resumePhase === 'submitting')) ||
      plan.batchSubmissionAttemptedAt === undefined ||
      plan.orderId ||
      !plan.frozenRequest ||
      !plan.requestFingerprint ||
      plan.withdraws.some(
        row =>
          normalizeStatus(row.status) !== 'SIGNED' ||
          !row.signedPayload ||
          row.intentHash !== undefined ||
          row.transactionHash !== undefined ||
          row.scheduledAt !== undefined
      )
    ) {
      throw new Error('Cluster batch is not eligible for rejection finalization')
    }
  }

  private async finishRejectedCluster(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialFundingPlan> {
    this.assertRejectedClusterCanFinalize(plan)
    for (const row of plan.withdraws) {
      await this.applyGraphStatus(
        plan,
        `withdraw:${row.sequence}`,
        'failed',
        undefined,
        'relay-failed'
      )
    }
    await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
    const graph = await this.options.repository.get(
      {
        keyDomainId: parseKeyDomainId(plan.keyDomainId),
        accountId: parseAccountId(plan.accountId)
      },
      parseTransactionId(plan.transactionId)
    )
    const failedSegment = (name: string) =>
      graph?.segments.find(
        segment =>
          segment.id === parseTransactionSegmentId(`segment:confidential:${plan.planId}:${name}`)
      )?.status === 'failed'
    if (
      !failedSegment('relay') ||
      plan.withdraws.some(row => !failedSegment(`withdraw:${row.sequence}`))
    ) {
      throw new Error('Cluster rejection graph is incomplete')
    }
    return this.updatePlan(plan, {
      phase: 'failed',
      resumePhase: undefined,
      withdraws: Object.freeze(
        plan.withdraws.map(row =>
          Object.freeze({ ...row, status: 'FAILED', errorStatus: plan.errorStatus })
        )
      )
    })
  }

  private async observeRefund(
    plan: ConfidentialFundingPlan,
    refresh: boolean
  ): Promise<ConfidentialFundingPlan> {
    const interval = refresh
      ? REFUND_STATUS_CHECK_INTERVAL_MS
      : refundStatusCheckInterval(plan, this.now())
    if (plan.settlementCheckedAt !== undefined && this.now() - plan.settlementCheckedAt < interval)
      return plan
    // Persist throttling across service-worker restarts without emitting an activity update.
    plan = Object.freeze({ ...plan, settlementCheckedAt: this.now() })
    await this.options.store.putPlan(plan)
    try {
      if (plan.orderId || plan.withdraws.some(row => row.intentHash)) {
        plan = await this.refreshSettlement(plan, undefined, true)
      } else if (plan.depositQuote) {
        const status = await this.readStatus(
          plan,
          plan.depositQuote.quote.depositAddress,
          'deposit'
        )
        if (status) {
          const depositSettlementStatus = normalizeStatus(status.status)
          if (depositSettlementStatus === 'REFUNDED') {
            plan = await this.updatePlan(plan, { phase: 'refunded' })
            void this.options
              .refreshPortfolio?.({
                keyDomainId: plan.keyDomainId,
                accountId: plan.accountId,
                chainIds: [plan.source.chainId],
                domain: 'chain'
              })
              .catch(() => {})
          }
        }
      }
    } catch {
      // Preserve the execution outcome. Observation must never request signatures or resubmit.
    }
    return plan
  }

  private async updateClusterOrderObservation(
    plan: ConfidentialFundingPlan,
    order: ConfidentialPrivateOrder
  ): Promise<ConfidentialFundingPlan> {
    if (!this.matchesClusterOrder(plan, order))
      throw new Error('Cluster order does not match the signed batch')
    const rows = plan.withdraws.map(row => {
      const observed = order.transactions.find(
        item => item.transactionType.toUpperCase() === 'WITHDRAW' && item.sequence === row.sequence
      )!
      const serviceStatus = normalizeStatus(observed.status)
      const serviceRefunded = serviceStatus === 'REFUNDED'
      const canSettleWithoutBroadcast =
        !observed.intentHash && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(serviceStatus)
      return Object.freeze({
        ...mergeConfidentialWithdrawObservation(row, {
          status: serviceRefunded || canSettleWithoutBroadcast ? observed.status : 'PROCESSING',
          // The private-order hash is not specified as a destination hash on refunds.
          ...(!serviceRefunded && observed.transactionHash
            ? { transactionHash: observed.transactionHash }
            : {}),
          ...(observed.errorStatus ? { errorStatus: observed.errorStatus } : {})
        }),
        ...(observed.scheduledAt !== undefined ? { scheduledAt: observed.scheduledAt } : {}),
        ...(observed.intentHash ? { intentHash: observed.intentHash } : {})
      })
    })
    return this.updatePlan(plan, {
      phase: isTerminalPhase(plan.phase) ? plan.phase : 'processing',
      orderId: order.orderId,
      backendStatus: order.status,
      withdraws: Object.freeze(rows)
    })
  }

  private async refreshSettlement(
    plan: ConfidentialFundingPlan,
    accessToken?: string,
    observationOnly = false
  ): Promise<ConfidentialFundingPlan> {
    const previousPhase = plan.phase
    const previousRows = plan.withdraws
    if (plan.operation === 'cluster' && plan.orderId) {
      const stored = observationOnly
        ? await this.options.store.getHistorySession(plan.network, plan.keyDomainId, plan.accountId)
        : null
      const walletToken = observationOnly
        ? stored?.principalType === 'wallet' &&
          stored.queryAddress.toLowerCase() === plan.signerId.toLowerCase() &&
          Date.parse(stored.expiresAt) > this.now() + SESSION_REFRESH_BUFFER_MS
          ? stored.token
          : undefined
        : await this.ensureOrderHistoryToken(plan)
      let details: readonly ConfidentialPrivateOrder[] = []
      try {
        if (walletToken)
          details = await this.options.api.getPrivateOrderDetails({
            walletToken,
            orderIds: [plan.orderId]
          })
      } catch (error) {
        if (
          error instanceof ConfidentialFundingApiError &&
          [401, 403].includes(error.status ?? -1)
        ) {
          await this.options.store.deleteHistorySession(
            plan.network,
            plan.keyDomainId,
            plan.accountId
          )
          if (!observationOnly) throw new Error('Wallet history authorization is required')
        }
        if (!observationOnly) throw error
      }
      const order = details.find(item => item.orderId === plan.orderId)
      if (order) {
        if (observationOnly) {
          try {
            plan = await this.updateClusterOrderObservation(plan, order)
          } catch {
            // An unbound history response cannot block independent settlement evidence.
          }
        } else plan = await this.updateClusterOrderObservation(plan, order)
      }
    }
    const statuses = await Promise.all(
      plan.withdraws.map(row =>
        row.status === 'CANCELLED' && row.errorStatus === INTENT_QUOTE_EXPIRED
          ? null
          : this.readStatus(plan, row.depositAddress, 'settlement', row.sequence)
      )
    )
    const rows = plan.withdraws.map((row, index) => {
      const status = statuses[index]
      return mergeConfidentialWithdrawObservation(row, {
        status: status?.status ?? row.status,
        transactionHash: status?.transactionHash,
        errorStatus: status?.errorStatus,
        settledOutputRaw:
          status?.settledAmountOutRaw && isPositiveRaw(status.settledAmountOutRaw)
            ? status.settledAmountOutRaw
            : undefined
      })
    })
    const newlySettled = rows.some((row, index) => {
      const current = normalizeStatus(row.status)
      const previous = normalizeStatus(previousRows[index].status)
      return (
        (current === 'SUCCESS' || current === 'COMPLETED') &&
        previous !== 'SUCCESS' &&
        previous !== 'COMPLETED'
      )
    })
    const settlement = aggregateConfidentialSettlement(rows.map(row => row.status))
    for (const row of rows) {
      const status = normalizeStatus(row.status)
      if (status === 'SUCCESS' || status === 'COMPLETED') {
        await this.applyGraphStatus(plan, `withdraw:${row.sequence}`, 'final', {
          ...(row.transactionHash ? { transactionHash: row.transactionHash } : {}),
          ...(plan.operation === 'withdraw' && row.transactionHash && row.settledOutputRaw
            ? {
                settledAmount: {
                  assetId: parseAssetId(plan.destination.assetId).id,
                  amountRaw: row.settledOutputRaw
                }
              }
            : {})
        })
      } else if (['FAILED', 'REFUNDED', 'EXPIRED', 'CANCELLED'].includes(status)) {
        await this.applyGraphStatus(
          plan,
          `withdraw:${row.sequence}`,
          'failed',
          row.transactionHash ? { transactionHash: row.transactionHash } : undefined,
          failureCode(status)
        )
      } else {
        await this.applyGraphStatus(
          plan,
          `withdraw:${row.sequence}`,
          'confirming',
          row.transactionHash ? { transactionHash: row.transactionHash } : undefined
        )
      }
    }
    const next = await this.updatePlan(plan, {
      phase:
        observationOnly && settlement === 'confirming'
          ? previousPhase
          : phaseForSettlement(settlement),
      withdraws: Object.freeze(rows),
      backendStatus: undefined,
      errorStatus: observationOnly ? plan.errorStatus : undefined
    })
    if (settlement === 'success') {
      await this.applyGraphStatus(next, 'relay', 'final')
    } else if (settlement !== 'confirming') {
      const aggregateFailure: TransactionFailureCode =
        settlement === 'refunded'
          ? 'refunded'
          : settlement === 'expired'
            ? 'expired'
            : settlement === 'cancelled'
              ? 'cancelled'
              : 'relay-failed'
      await this.applyGraphStatus(next, 'relay', 'failed', undefined, aggregateFailure)
    }
    if (
      isTerminalPhase(next.phase) &&
      (!observationOnly ||
        next.phase !== previousPhase ||
        rows.some((row, index) => row.status !== previousRows[index].status))
    ) {
      await this.refreshPlanBalance(next, accessToken).catch(() => {})
      if (newlySettled && next.destinationDomain !== 'shield') {
        void this.options
          .refreshPortfolio?.({
            keyDomainId: next.keyDomainId,
            accountId: next.accountId,
            chainIds: [next.destination.chainId],
            domain: 'chain'
          })
          .catch(() => {})
      }
    } else if (newlySettled) {
      await this.options
        .refreshPortfolio?.({
          keyDomainId: plan.keyDomainId,
          accountId: plan.accountId,
          chainIds: [plan.source.chainId],
          domain: 'confidential'
        })
        .catch(() => {})
      if (plan.destinationDomain !== 'shield') {
        void this.options
          .refreshPortfolio?.({
            keyDomainId: plan.keyDomainId,
            accountId: plan.accountId,
            chainIds: [plan.destination.chainId],
            domain: 'chain'
          })
          .catch(() => {})
      }
    }
    return next
  }

  private async handleContinuationError(
    planId: string,
    error: unknown
  ): Promise<ConfidentialFundingPlan> {
    const plan = await this.options.store.getPlan(planId)
    if (!plan || plan.network !== this.options.network) throw error
    if (isTerminalPhase(plan.phase)) return plan
    if (isClusterRejectionReason(plan.errorStatus)) {
      await this.scheduleMonitoring()
      return plan
    }
    console.error(
      '[Confidential Funding] Continuation failed',
      {
        planId: plan.planId,
        phase: plan.phase,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        serviceStatus: error instanceof ConfidentialFundingApiError ? error.status : null,
        retryable: retryableFundingError(error)
      },
      ...developmentErrorArgs(error)
    )
    if (authenticationError(error)) {
      if (error instanceof ConfidentialFundingApiError && [401, 403].includes(error.status ?? -1)) {
        await this.options.store.deleteSession(plan.network, plan.keyDomainId, plan.accountId)
      }
      return this.updatePlan(plan, {
        phase: 'needs-auth',
        resumePhase: plan.phase === 'needs-auth' ? plan.resumePhase : plan.phase
      })
    }
    if (retryableFundingError(error)) {
      await this.scheduleMonitoring()
      return plan
    }
    return this.updatePlan(plan, {
      errorStatus:
        error instanceof ConfidentialFundingApiError && error.status !== null
          ? `SERVICE_${error.status}`
          : 'LOCAL_PROCESSING_FAILED'
    })
  }

  private async readUsableSession(identity: ConfidentialSigningIdentity) {
    return this.readUsableSessionForScope(
      identity.context.chainAccount.scope.keyDomainId,
      identity.context.chainAccount.scope.accountId
    )
  }

  private async readUsableSessionForPlan(plan: ConfidentialFundingPlan) {
    return this.readUsableSessionForScope(plan.keyDomainId, plan.accountId)
  }

  private async readUsableSessionForScope(keyDomainId: string, accountId: string) {
    const session = await this.options.store.getSession(
      this.options.network,
      keyDomainId,
      accountId
    )
    if (!session) return null
    if (session.expiresAt > this.now() + SESSION_REFRESH_BUFFER_MS) return session
    if (session.refreshExpiresAt <= this.now()) return null
    try {
      const refreshed = await this.options.api.refresh(session)
      await this.options.store.putSession(this.options.network, keyDomainId, accountId, refreshed)
      return refreshed
    } catch (error) {
      console.error('[Confidential Funding] Session refresh failed', error)
      return null
    }
  }

  private async reconcileDepositRequirement(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): Promise<ConfidentialFundingPlan> {
    const session = await this.readUsableSession(identity)
    if (!session) throw new Error('Confidential authorization session is unavailable')
    const balances = await this.readAndCacheBalances(identity, session.accessToken)
    const available = getConfidentialAvailableForAsset(balances, plan.source.protocolAssetId) ?? '0'
    if (!plan.requiresDeposit) {
      if (isDirectWithdraw(plan) || plan.operation === 'cluster') {
        const plans = (await this.options.store.listPlans()).filter(
          other =>
            other.network === plan.network &&
            other.keyDomainId === plan.keyDomainId &&
            other.accountId === plan.accountId
        )
        this.assertUnreservedBalance(
          plans,
          plan.source.protocolAssetId,
          plan.source.amountRaw,
          available,
          plan.planId
        )
      } else if (BigInt(available) < BigInt(plan.source.amountRaw)) {
        throw new Error('Confidential balance changed. Review the transfer again.')
      }
      return this.updatePlan(plan, { confidentialBaselineRaw: available })
    }
    return this.updatePlan(plan, { confidentialBaselineRaw: available })
  }

  private async resolveShieldAccountIdentity(): Promise<ConfidentialSigningIdentity> {
    let lastError: unknown = new Error('Confidential EVM network is unavailable')
    for (const network of this.options.evmNetworks) {
      try {
        return await this.options.signer.resolveIdentity(parseChainId(network.chainId).id)
      } catch (error) {
        lastError = error
      }
    }
    throw lastError
  }

  private async resolveFundingSigningChain(input: {
    source: { chainId: string }
    destination: { chainId: string }
  }): Promise<ChainId> {
    if (
      input.source.chainId.startsWith('eip155:') ||
      input.destination.chainId.startsWith('eip155:')
    ) {
      return confidentialSigningChainId(input.source.chainId, input.destination.chainId)
    }
    return (await this.resolveShieldAccountIdentity()).context.chainAccount.scope.chainId
  }

  private async ensureSession(
    identity: ConfidentialSigningIdentity,
    authenticate: boolean,
    expiresAt?: number,
    hardwareReview?: ConfidentialHardwareMessageReview
  ) {
    const session = await this.readUsableSession(identity)
    if (session || !authenticate) return session
    const scope = identity.context.chainAccount.scope
    const key = JSON.stringify([
      this.options.network,
      scope.keyDomainId,
      scope.accountId,
      identity.address
    ])
    const pending = this.authenticating.get(key)
    if (pending) return pending
    const operation = this.authenticateSession(identity, expiresAt, hardwareReview)
    this.authenticating.set(key, operation)
    try {
      return await operation
    } finally {
      if (this.authenticating.get(key) === operation) this.authenticating.delete(key)
    }
  }

  private async authenticateSession(
    identity: ConfidentialSigningIdentity,
    expiresAt?: number,
    hardwareReview?: ConfidentialHardwareMessageReview
  ) {
    const unsigned = await this.options.api.createAuthPayload(identity.address)
    const signed = await this.options.signer.signMessage({
      identity,
      chainId: identity.context.chainAccount.scope.chainId,
      payload: unsigned.payload,
      expiresAt: Math.min(unsigned.expiresAt ?? Infinity, expiresAt ?? Infinity),
      hardwareReview
    })
    const authenticated = await this.options.api.authenticate(signed)
    const scope = identity.context.chainAccount.scope
    if (identity.context.keyDomainSource.kind === 'hardware') {
      const current = await this.options.signer.resolveIdentity(scope.chainId)
      this.assertSameAccount(identity, current)
      if (identity.context.generationId !== current.context.generationId) {
        throw new Error('Active Wallet Account changed during Shield authorization')
      }
    }
    await this.options.store.putSession(
      this.options.network,
      scope.keyDomainId,
      scope.accountId,
      authenticated
    )
    return authenticated
  }

  private async refreshPortfolioBalances(
    identity: ConfidentialSigningIdentity,
    accessToken: string
  ) {
    const scope = identity.context.chainAccount.scope
    const key = JSON.stringify([this.options.network, scope.keyDomainId, scope.accountId])
    let refresh = this.balanceRefreshes.get(key)
    if (!refresh) {
      refresh = new DedupPromise<readonly ConfidentialBalance[]>()
      this.balanceRefreshes.set(key, refresh)
    }
    try {
      return await refresh.run(() => this.readAndCacheBalances(identity, accessToken))
    } finally {
      if (this.balanceRefreshes.get(key) === refresh && !refresh.isPending) {
        this.balanceRefreshes.delete(key)
      }
    }
  }

  private async readAndCacheBalances(identity: ConfidentialSigningIdentity, accessToken: string) {
    const requestedAt = this.now()
    const balances = await this.options.api.getBalances(accessToken)
    await this.options.store.putBalances(
      this.options.network,
      identity.context.chainAccount.scope.keyDomainId,
      identity.context.chainAccount.scope.accountId,
      balances,
      requestedAt
    )
    return balances
  }

  private async readAndCacheBalancesForPlan(plan: ConfidentialFundingPlan, accessToken: string) {
    const requestedAt = this.now()
    const balances = await this.options.api.getBalances(accessToken)
    await this.options.store.putBalances(
      this.options.network,
      plan.keyDomainId,
      plan.accountId,
      balances,
      requestedAt
    )
    return balances
  }

  private async refreshPlanBalance(plan: ConfidentialFundingPlan, accessToken?: string) {
    const balances = accessToken
      ? await this.readAndCacheBalancesForPlan(plan, accessToken).catch(() => null)
      : null
    await this.options.refreshPortfolio?.({
      keyDomainId: plan.keyDomainId,
      accountId: plan.accountId,
      chainIds: [plan.source.chainId],
      domain: 'confidential',
      ...(balances === null ? {} : { balanceUpdated: true as const })
    })
  }

  private async ensureGraph(plan: ConfidentialFundingPlan): Promise<void> {
    if (!plan.requiresDeposit && !plan.requestFingerprint) return
    const scope = {
      keyDomainId: parseKeyDomainId(plan.keyDomainId),
      accountId: parseAccountId(plan.accountId)
    }
    const existing = await this.options.repository.get(
      scope,
      parseTransactionId(plan.transactionId)
    )
    if (existing && !isGasStationFundingActivityGraph(existing)) {
      const origin = existing.segments.find(segment => segment.role === 'origin')
      if (
        !plan.preparedDeposit?.transactionHash ||
        origin?.status === 'final' ||
        origin?.status === 'failed'
      )
        return
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const current =
          attempt === 0
            ? existing
            : await this.options.repository.get(scope, parseTransactionId(plan.transactionId))
        if (!current) return
        const result = await writeLocalActivity(
          'backfillConfidentialEvmOrigin',
          this.options.repository,
          {
            scope,
            transactionId: parseTransactionId(plan.transactionId),
            expectedRootRevision: current.root.revision,
            transactionHash: plan.preparedDeposit.transactionHash,
            legacySenderAddress: plan.source.address,
            preparedTransfer: plan.preparedDeposit.preparedTransfer,
            observedAt: this.now()
          }
        )
        if (result.status === 'revision-conflict') continue
        if (result.status === 'applied') this.notifyActivityChanged(plan)
        return
      }
      return
    }
    const prepared = plan.preparedDeposit
      ? parsePreparedEvmTransfer(plan.preparedDeposit.preparedTransfer)
      : null
    const feeAsset = prepared
      ? this.options.assets
          .list(parseChainId(plan.source.chainId).id)
          .find(entry => entry.asset.kind === 'native')?.asset.id
      : undefined
    const graph = createConfidentialFundingGraph({
      planId: plan.planId,
      ...(plan.purpose ? { purpose: plan.purpose } : {}),
      ...(plan.operation
        ? {
            operation: plan.operation,
            sourceDomain: plan.sourceDomain,
            destinationDomain: plan.destinationDomain
          }
        : {}),
      scope,
      source: {
        chainId: plan.source.chainId,
        assetId: plan.source.assetId,
        amountRaw: plan.source.amountRaw,
        address: plan.source.address,
        ...(prepared
          ? {
              evmSenderAddress: prepared.from,
              evm: {
                nonce: prepared.transaction.nonce,
                maxFeePerGasWei:
                  prepared.transaction.type === 'legacy'
                    ? prepared.transaction.gasPrice
                    : prepared.transaction.maxFeePerGas,
                maxPriorityFeePerGasWei:
                  prepared.transaction.type === 'legacy'
                    ? '0'
                    : prepared.transaction.maxPriorityFeePerGas,
                gasLimit: prepared.transaction.gasLimit,
                ...(prepared.transaction.input.length >= 10
                  ? { methodSelector: prepared.transaction.input.slice(0, 10).toLowerCase() }
                  : {}),
                unsignedTransaction: prepared.transaction
              }
            }
          : {}),
        ...(feeAsset && prepared
          ? {
              feeAssetId: feeAsset,
              maximumFeeRaw: (
                BigInt(prepared.transaction.gasLimit) *
                BigInt(
                  prepared.transaction.type === 'legacy'
                    ? prepared.transaction.gasPrice
                    : prepared.transaction.maxFeePerGas
                )
              ).toString()
            }
          : {}),
        ...(plan.preparedDeposit?.transactionHash
          ? { transactionHash: plan.preparedDeposit.transactionHash }
          : {})
      },
      destination: {
        chainId: plan.destination.chainId,
        assetId: plan.destination.assetId,
        expectedAmountRaw: plan.expectedOutputRaw,
        address: plan.destination.address
      },
      externalRecipient: Boolean(plan.externalRecipient) && plan.purpose === undefined,
      withdrawDepositAddresses: plan.withdraws.map(row => row.depositAddress || null),
      requiresDeposit: plan.requiresDeposit,
      signedWithdrawFingerprint: plan.requestFingerprint,
      now: plan.createdAt
    })
    if (existing && isGasStationFundingActivityGraph(existing)) {
      const replaced = await this.options.repository.replaceNonTerminal(graph)
      if (replaced.status !== 'applied') {
        throw new Error('Confidential funding transaction ID conflicts')
      }
      this.notifyActivityChanged(plan)
      return
    }
    const result = await writeLocalActivity('create', this.options.repository, graph)
    if (result.status === 'id-conflict') {
      throw new Error('Confidential funding transaction ID conflicts')
    }
    this.notifyActivityChanged(plan)
  }

  private async applyEvmObservation(
    plan: ConfidentialFundingPlan,
    observation: NonNullable<Awaited<ReturnType<typeof observeEvmTransaction>>>
  ): Promise<void> {
    const scope = {
      keyDomainId: parseKeyDomainId(plan.keyDomainId),
      accountId: parseAccountId(plan.accountId)
    }
    const transactionId = parseTransactionId(plan.transactionId)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const graph = await this.options.repository.get(scope, transactionId)
      if (!graph) return
      const segment = graph.segments.find(item => item.id.endsWith(':origin'))
      if (!segment) return
      const event = createEvmTransactionSegmentEvent({
        segment,
        observation,
        eventId: parseTransactionEventId(`event:confidential:${crypto.randomUUID()}`),
        observedAt: this.now()
      })
      if (!event) return
      const result = await writeLocalActivity('applySegmentEvent', this.options.repository, {
        scope,
        transactionId,
        segmentId: segment.id,
        event,
        expectedRootRevision: graph.root.revision,
        expectedSegmentRevision: segment.revision
      })
      if (result.status !== 'revision-conflict') {
        this.notifyActivityChanged(plan)
        return
      }
    }
  }

  private async applyGraphStatus(
    plan: ConfidentialFundingPlan,
    segment: 'origin' | 'relay' | `withdraw:${number}`,
    status: TransactionLifecycleStatus,
    evidence?: TransactionSegmentEvidence,
    failure?: TransactionFailureCode
  ): Promise<void> {
    const scope = {
      keyDomainId: parseKeyDomainId(plan.keyDomainId),
      accountId: parseAccountId(plan.accountId)
    }
    const transactionId = parseTransactionId(plan.transactionId)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const graph = await this.options.repository.get(scope, transactionId)
      if (!graph) return
      const segmentId = parseTransactionSegmentId(`segment:confidential:${plan.planId}:${segment}`)
      const current = graph.segments.find(item => item.id === segmentId)
      if (!current || current.status === 'final' || current.status === 'failed') return
      const now = this.now()
      const event = {
        id: parseTransactionEventId(`event:confidential:${crypto.randomUUID()}`),
        status,
        cause: status === 'failed' ? ('failure' as const) : ('progress' as const),
        observedAt: now,
        ...(evidence ? { evidence } : {}),
        ...(status === 'failed'
          ? { failure: { code: failure ?? 'relay-failed', occurredAt: now } }
          : {})
      }
      const result = await writeLocalActivity('applySegmentEvent', this.options.repository, {
        scope,
        transactionId,
        segmentId,
        event,
        expectedRootRevision: graph.root.revision,
        expectedSegmentRevision: current.revision
      })
      if (result.status !== 'revision-conflict') {
        this.notifyActivityChanged(plan)
        return
      }
    }
  }

  private async requirePlan(planId: string): Promise<ConfidentialFundingPlan> {
    const plan = await this.options.store.getPlan(planId)
    if (!plan || plan.network !== this.options.network) {
      throw new Error('Confidential funding plan was not found')
    }
    return plan
  }

  private async readStatus(
    plan: ConfidentialFundingPlan,
    depositAddress: string,
    stage: 'deposit' | 'before-submit' | 'submit-recovery' | 'settlement',
    sequence?: number
  ) {
    const order =
      stage === 'deposit'
        ? plan.depositQuote?.oneClickOrder
        : plan.withdraws.find(row => row.sequence === sequence)?.oneClickOrder
    if (
      order?.depositAddress !== depositAddress ||
      (stage === 'deposit' && order.depositMemo !== plan.depositQuote?.quote.depositMemo)
    )
      return null
    try {
      return await this.readOwnerStatus(
        plan,
        order,
        needsOneClickOwnerStatus(plan) &&
          plan.phase !== 'needs-auth' &&
          !isTerminalPhase(plan.phase)
      )
    } catch (error) {
      if (error instanceof OneClickAuthorizationRequired) {
        const identity = await this.requirePlanIdentity(plan).catch(() => null)
        if (identity?.context.keyDomainSource.kind === 'hardware') throw error
        return null
      }
      console.warn(
        '[Confidential Funding] Status request failed',
        {
          planId: plan.planId,
          phase: plan.phase,
          stage,
          ...(sequence === undefined ? {} : { sequence }),
          errorName: error instanceof Error ? error.name : 'UnknownError',
          serviceStatus: error instanceof ConfidentialFundingApiError ? error.status : null
        },
        ...developmentErrorArgs(error)
      )
      return null
    }
  }

  private async requirePlanIdentity(plan: ConfidentialFundingPlan) {
    const identity = await this.options.signer.resolveIdentity(
      await this.resolveFundingSigningChain(plan)
    )
    this.assertOwnZcashFundingRecipient(plan)
    if (
      identity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== plan.accountId ||
      identity.address !== plan.signerId ||
      identity.addressIndex !== plan.addressIndex ||
      (plan.operation === undefined
        ? requireConfidentialPea(identity).toLowerCase() !== plan.destination.address.toLowerCase()
        : plan.operation === 'deposit'
          ? plan.source.address.toLowerCase() !==
            (plan.sourceDomain === 'private'
              ? requireConfidentialPea(identity)
              : identity.address
            ).toLowerCase()
          : plan.operation === 'swap'
            ? plan.source.address.toLowerCase() !== identity.address.toLowerCase() ||
              plan.destination.address.toLowerCase() !== identity.address.toLowerCase()
            : plan.operation === 'confidential-transfer'
              ? plan.source.address.toLowerCase() !== identity.address.toLowerCase() ||
                !isAddress(plan.destination.address) ||
                /^0x0{40}$/i.test(plan.destination.address) ||
                (plan.destination.address.toLowerCase() === identity.address.toLowerCase() &&
                  plan.source.protocolAssetId === plan.destination.protocolAssetId)
              : plan.externalRecipient
                ? !isValidExternalRecipient(
                    plan.externalRecipient,
                    plan.destination.chainId,
                    plan.network,
                    plan.purpose
                  ) ||
                  !externalRecipientsMatch(
                    plan.externalRecipient,
                    plan.destination.address,
                    plan.destination.chainId,
                    plan.network
                  ) ||
                  plan.source.address.toLowerCase() !== identity.address.toLowerCase()
                : plan.destination.address.toLowerCase() !==
                  (plan.destinationDomain === 'private'
                    ? requireConfidentialPea(identity)
                    : identity.address
                  ).toLowerCase())
    ) {
      throw new Error('Active Wallet Account changed before private funding completed')
    }
    return identity
  }

  private assertOwnZcashFundingRecipient(value: {
    readonly purpose?: ConfidentialFundingPurpose
    readonly operation?: string
    readonly sourceDomain?: string
    readonly destinationDomain?: string
    readonly network?: Network
    readonly keyDomainId?: string
    readonly accountId?: string
    readonly source: { readonly assetId: string; readonly protocolAssetId: string }
    readonly destination: {
      readonly chainId: string
      readonly assetId: string
      readonly protocolAssetId: string
    }
    readonly externalRecipient?: string
  }): void {
    if (value.purpose === undefined) return
    const sameAssetSwap = value.purpose === 'same-asset-zec-swap'
    const isMove = value.purpose === 'move' || sameAssetSwap
    const isNativeZecSwap = value.purpose === 'native-zec-swap'
    const active = this.options.getNativeZecActiveAccount?.()
    const network = this.options.network
    const chainId = getZcashChainId(network)
    const assetId = `${chainId}/slip44:133`
    const recipient = value.externalRecipient
    const error = isNativeZecSwap
      ? 'Native ZEC swap must receive into the current account'
      : 'ZEC transfers must use a receive address from the current account'
    if (
      (!isMove && !isNativeZecSwap) ||
      value.operation !== 'withdraw' ||
      value.sourceDomain !== 'shield' ||
      value.destinationDomain !== 'public' ||
      value.destination.chainId !== chainId ||
      value.destination.assetId !== assetId ||
      value.destination.protocolAssetId !== ZEC_ZCASH_ASSET ||
      (isMove &&
        (value.source.assetId !== assetId || value.source.protocolAssetId !== ZEC_ZCASH_ASSET)) ||
      (isNativeZecSwap && value.source.protocolAssetId === ZEC_ZCASH_ASSET) ||
      typeof recipient !== 'string' ||
      !recipient ||
      !active ||
      value.network !== network ||
      active.network !== value.network ||
      active.walletId !== value.keyDomainId ||
      active.accountId !== value.accountId
    )
      throw new Error(error)
    if (
      isNativeZecSwap &&
      active.bonsaiReceiveAddress === recipient &&
      hasTransparentIncludingUnifiedEncoding(recipient, network)
    )
      return
    if (!active.refundAddresses.includes(recipient)) throw new Error(error)
    const parsed = parseZcashAddress(recipient, network)
    if (sameAssetSwap && parsed.scheme !== 'zcash-full-unified')
      throw new Error('This ZEC swap requires the current account’s unified receive address')
    if (
      !parsed.scheme.startsWith('zcash-transparent-') &&
      !recipient.startsWith(network === 'mainnet' ? 'u1' : 'utest1')
    )
      throw new Error('This ZEC transfer requires a transparent or unified receive address')
  }

  private assertSameAccount(
    source: ConfidentialSigningIdentity,
    destination: ConfidentialSigningIdentity
  ): void {
    if (
      source.context.chainAccount.scope.keyDomainId !==
        destination.context.chainAccount.scope.keyDomainId ||
      source.context.chainAccount.scope.accountId !==
        destination.context.chainAccount.scope.accountId ||
      source.address !== destination.address ||
      source.addressIndex !== destination.addressIndex
    ) {
      throw new Error(
        'Confidential funding source and destination do not belong to the same Account'
      )
    }
  }

  private requireRpc(chainId: string): EvmTransactionRpc & EvmBroadcastRpc {
    const rpc = this.rpcByChain.get(chainId)
    if (!rpc) throw new Error('Confidential funding EVM network is unavailable')
    return rpc
  }

  private async updatePlan(
    plan: ConfidentialFundingPlan,
    changes: Partial<ConfidentialFundingPlan>
  ): Promise<ConfidentialFundingPlan> {
    const next = Object.freeze({ ...plan, ...changes, updatedAt: this.now() })
    await this.options.store.putPlan(next)
    this.notifyActivityChanged(next)
    return next
  }

  private notifyActivityChanged(plan: ConfidentialFundingPlan): void {
    void this.options
      .onActivityChanged?.({
        network: plan.network,
        keyDomainId: plan.keyDomainId,
        accountId: plan.accountId
      })
      .catch(() => {})
  }

  private async scheduleMonitoring(delayInMinutes?: number): Promise<void> {
    await confidentialMonitoringQueue.run(async () => {
      if (this.options.scheduleMonitoring) {
        await this.options.scheduleMonitoring(delayInMinutes)
        return
      }
      const delay = delayInMinutes ?? CONFIDENTIAL_FUNDING_MONITOR_DELAY_MINUTES
      const alarm = await chrome.alarms.get(CONFIDENTIAL_FUNDING_MONITOR_ALARM)
      if (
        alarm &&
        alarm.scheduledTime > this.now() &&
        alarm.scheduledTime <= this.now() + delay * 60_000
      )
        return
      await chrome.alarms.create(CONFIDENTIAL_FUNDING_MONITOR_ALARM, { delayInMinutes: delay })
    })
  }
}
