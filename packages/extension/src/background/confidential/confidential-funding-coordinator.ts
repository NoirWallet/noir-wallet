import {
  ConfidentialExternalOrders,
  assertExternalShieldAddressUnused,
  buildExternalShieldDeposit,
  externalDepositSettlementError,
  findReusableExternalShieldDeposit,
  isUnfundedIntentStatus,
  matchesClusterOrder,
  resolveExternalShieldOrderViewer,
  retryableFundingError,
  shieldDepositDisposition,
  shieldDepositHasArrived,
  shieldDepositWaitNeedsHold,
  validateExternalShieldDepositRequest
} from '@/services/confidential/confidential-external-orders'
import {
  previewFundingNetworkFee,
  type FundingNetworkFee
} from '@/services/confidential/confidential-funding-fees'
import {
  ClusterWithdrawFeeUnrepresentable,
  ConfidentialFundingQuotes,
  clusterDepositBinding,
  confidentialOwnerOrderMatches,
  projectClusterFundingPreview,
  projectDepositFundingPreview,
  projectDirectFundingPreview,
  quoteDeadline
} from '@/services/confidential/confidential-funding-quotes'
import {
  buildClusterFundingPlan,
  buildDirectFundingPlan,
  buildLegacyFundingPlan,
  directApprovalIntent,
  isNearConfidentialDeposit,
  reviewFromPlan
} from '@/services/confidential/confidential-funding-review'
import {
  confidentialIntentStandard,
  confidentialSignerFamily,
  confidentialSigningChainId,
  directConfidentialRecipientType,
  directSpendFeesMatch,
  isBoundedLabel,
  keepsFrozenConfidentialQuote,
  nearCatalogProtocolMapped,
  parseConfidentialFundingRoute,
  spendsShieldBalance,
  type ParsedConfidentialFundingInput,
  type PrepareConfidentialFundingInput
} from '@/services/confidential/confidential-funding-route'
import {
  isPositiveRaw,
  isRawAmount,
  validatedFrozenRequest
} from '@/core/transactions/confidential-funding-binding'
import {
  assertUnreservedBalance,
  isConfidentialEvmSigner,
  isTerminalPhase,
  normalizeStatus,
  shieldBalanceCovers,
  shieldSpendableByProtocol
} from '@/core/transactions/confidential-balance'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { isGasStationFundingActivityGraph } from '@/infrastructure/persistence/repositories/transaction-repository-support'
import type { Network } from '@/types'
import { isTransactionSubmissionUnknown } from '@/core/zcash/transfer-result'
import { NOIR_RECEIVE_REFERRAL } from '@/config/intents'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { developmentErrorArgs, logDevelopmentError, logger } from '@/lib/logger'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  assertExternalShieldDepositQuoteFresh,
  assertReviewedShieldZcashDeposit,
  assertShieldZcashDepositDeadline,
  hasExternalShieldDepositFunding,
  isExternalShieldDepositAwaitingSubmission,
  matchesExternalShieldDepositRequest,
  shouldAutoRefreshExternalShieldDeposit,
  ExternalShieldDepositError,
  type ExternalShieldDepositFailureStage,
  type ReviewedShieldZcashDeposit
} from '@/services/confidential/confidential-external-deposit'
import { isAddress, toHex } from 'viem'
import {
  planNearIncognitoCluster,
  NEAR_MOVE_UNAVAILABLE,
  type NearIncognitoClusterPlan
} from '@/core/chains/near/near-incognito-move'
import { getEvmNetworkConfig, getNearNetworkConfig } from '@/config/networks'
import {
  requiresSigningInteraction,
  supportsNativeZecViewerAuthorization
} from '@/core/wallet/execution-capability'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import {
  externalRecipientsMatch,
  isValidExternalRecipient
} from '@/services/confidential/confidential-funding-recipient'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { OneClickOrder, OneClickViewer } from '@/core/transactions/one-click-order'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import { resolveManagedIntentsAssets } from '@/services/tokens/intents-managed-assets'
import type { ChainId } from '@/core/chains/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { resolveConfidentialIdentity } from '@/core/accounts/confidential-identity'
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
  type ConfidentialFundingPurpose,
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  buildConfidentialPortfolioView,
  aggregateConfidentialSettlement,
  assertDirectConfidentialWithdrawIntentBinding,
  assertConfidentialIntentBinding,
  createConfidentialFundingGraph,
  createExternalShieldDepositGraph,
  fingerprintConfidentialValue,
  fingerprintDirectConfidentialApproval,
  combineConfidentialSignerBalances,
  filterConfidentialPortfolioMappings,
  getConfidentialAvailableForAsset,
  mergeConfidentialBalancesIntoPortfolio,
  projectConfidentialOnlyEvmAssets,
  mergeConfidentialWithdrawObservation,
  needsConfidentialSubmissionCheck,
  normalizeConfidentialWithdrawRequest,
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
} from '@/services/confidential'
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
  broadcastSignedEvmTransaction,
  createConfiguredEvmRpcClient,
  createEvmTransactionSegmentEvent,
  EvmRpcError,
  EvmTransactionError,
  isEvmSpeedUpReplacement,
  observeEvmTransaction,
  parsePreparedEvmTransfer,
  type EvmBroadcastRpc,
  type EvmTransactionRpc
} from '@/infrastructure/chains/evm'
import type { EvmNetworkConfig } from '@/config/networks'
import {
  ConfidentialFundingApi,
  ConfidentialFundingApiError,
  type ConfidentialBalance,
  type ConfidentialPrivateOrder,
  type ConfidentialSession,
  type ConfidentialStatus
} from '@/services/confidential/confidential-funding-api'
import {
  EvmConfidentialDepositAdapter,
  isEvmConfidentialDepositIdentity,
  type ConfidentialDepositAdapter,
  type NearConfidentialAccount
} from './confidential-funding-adapters'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import {
  isNearWrappedProtocolAsset,
  nearOperationWalletAssetId
} from '@/core/chains/near/near-portfolio-assets'
import { loadConfidentialViewerChoice } from './confidential-viewer-choice'
import {
  chooseConfidentialOneClickViewer,
  confidentialOneClickViewerError,
  NEAR_ML_DSA_VIEWER_UNAVAILABLE
} from '@/services/swap/rhea/rhea-swap-protocol'
import {
  isNearImplicitAccountId,
  parseNearAccountId,
  parseNearOriginRefundAccount
} from '@/core/chains/near/identifiers'
import {
  parsePreparedNearConfidentialDeposit,
  type NearTransactionStatus
} from '@/infrastructure/chains/near'
import {
  ConfidentialFundingSigner,
  requireConfidentialPea,
  type ConfidentialHardwareMessageReview,
  type ConfidentialSigningIdentity
} from './confidential-funding-signer'
import { ChromeConfidentialFundingStore } from './confidential-funding-store'
import {
  NativeZecIntentsSwapCoordinator,
  type NativeZecActiveAccountReader
} from '../swap/native-zec-intents-swap'
import {
  ShieldDappCoordinator,
  shieldDappSiteFingerprint
} from '../dapp/shield/shield-dapp-coordinator'
import type { ShieldDappOperationReport } from '@/services/confidential/shield-dapp-projection'
import {
  authorizeOneClickOrderOwner,
  type queryOneClickOrderStatus
} from '../swap/one-click/one-click-status'
import { OneClickAuthorizationRequired } from '@/services/swap/intents/one-click-status-client'
import {
  sameNativeZecQuoteBinding,
  zecToZats,
  type PrepareNativeZecIntentsSwapInput
} from '@/core/transactions/native-zec-intents-swap'
import type { QuoteBinding } from '@/types/wallet'

export {
  confidentialSigningChainId,
  spendsShieldBalance,
  type PrepareConfidentialFundingInput
} from '@/services/confidential/confidential-funding-route'

const SESSION_REFRESH_BUFFER_MS = 60_000
// Every EVM signer shares the unsuffixed balance record.
const CONFIDENTIAL_EVM_BALANCE_SIGNER = `0x${'0'.repeat(40)}`
export const CONFIDENTIAL_FUNDING_MONITOR_ALARM = 'confidential-funding-monitor'

const CONFIDENTIAL_FUNDING_MONITOR_DELAY_MINUTES = 20 / 60
const INTENT_QUOTE_EXPIRED = 'INTENT_QUOTE_EXPIRED'
export type ClusterRejectionReason = 'APP_FEE_REJECTED_2002' | 'BACKEND_CONFIRMED_REJECTION'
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

function confidentialSpendViewer(
  identity: Pick<ConfidentialSigningIdentity, 'kind' | 'address'>
): OneClickViewer {
  return {
    chainFamily: identity.kind,
    walletAddress: identity.address,
    ...(identity.kind === 'evm' ? { signingMode: 'public' as const } : {})
  }
}

function storedSpendViewer(plan: ConfidentialFundingPlan): OneClickViewer {
  return confidentialSpendViewer({
    kind: isConfidentialEvmSigner(plan.signerId) ? 'evm' : 'near',
    address: plan.signerId
  })
}

type ClusterFundingInput = Extract<PrepareConfidentialFundingInput, { operation: 'cluster' }>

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
  readonly getNativeZecActiveAccount?: NativeZecActiveAccountReader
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
  readonly accountHasSolanaAddress?: (
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>
  ) => Promise<boolean>
  readonly nearAccountExists?: (accountId: string) => Promise<boolean>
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
  readonly nearDeposit?: Readonly<{
    resolveAccount(identity: ConfidentialSigningIdentity): Promise<NearConfidentialAccount>
    adapter: ConfidentialDepositAdapter & {
      estimateNetworkFee?(input: {
        readonly identity: ConfidentialSigningIdentity
        readonly chainId: string
        readonly assetId: string
        readonly recipient: string
        readonly amountRaw: string
        readonly sourceDomain: 'public' | 'private'
        readonly originAssetId?: string
      }): Promise<{
        readonly maximumFeeYocto: string
        readonly storageReserveYocto: string
        readonly attachedDepositsYocto: string
      }>
    }
    broadcastSignedTransaction(rawTransaction: string): Promise<string>
    getTransactionStatus(transactionHash: string, signerId: string): Promise<NearTransactionStatus>
  }>
}

function shieldPrincipalKind(
  identity: Pick<ConfidentialSigningIdentity, 'kind' | 'address'>
): 'evm' | 'near' {
  if (identity.kind === 'near' || identity.kind === 'evm') return identity.kind
  return isConfidentialEvmSigner(identity.address) ? 'evm' : 'near'
}

function shieldPrincipalViewer(
  identity: Pick<ConfidentialSigningIdentity, 'kind' | 'address'>
): OneClickViewer {
  return confidentialSpendViewer({
    kind: shieldPrincipalKind(identity),
    address: identity.address
  })
}

async function shieldDepositQuoteViewer(
  input: {
    readonly keyDomainId: string
    readonly accountId: string
  },
  spendIdentity: ConfidentialSigningIdentity
): Promise<OneClickViewer> {
  // The 1Click user is the confidential principal, the same identity as signerId.
  // refundTo stays the source-chain sender and does not choose the viewer.
  const principal = shieldPrincipalViewer(spendIdentity)
  if (principal.chainFamily !== 'near') return principal
  const choice = await loadConfidentialViewerChoice({
    walletId: input.keyDomainId,
    accountId: input.accountId,
    nearAccountId: principal.walletAddress
  }).catch(() => null)
  const viewer = chooseConfidentialOneClickViewer(principal, choice)
  if (viewer) return viewer
  throw new Error(
    confidentialOneClickViewerError(principal, choice) ?? NEAR_ML_DSA_VIEWER_UNAVAILABLE
  )
}

function evmShieldAccountUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === 'Confidential funding requires a supported active EVM Account'
  )
}

function logShieldDepositStatusCategory(
  plan: Pick<ConfidentialFundingPlan, 'planId' | 'phase'>,
  category: string
): void {
  logger.info(
    `Shield deposit status planId=${plan.planId} phase=${plan.phase} category=${category}`
  )
}

function logShieldDepositWait(
  plan: Pick<ConfidentialFundingPlan, 'planId' | 'phase' | 'minimumOutputRaw'>,
  status: ConfidentialStatus,
  originStatus: string
): void {
  const settled = status.settledAmountOutRaw
  const hasSettledAmount = settled !== undefined && isPositiveRaw(settled)
  const meetsMinimum =
    hasSettledAmount &&
    isRawAmount(plan.minimumOutputRaw) &&
    BigInt(settled) >= BigInt(plan.minimumOutputRaw)
  logger.info(
    [
      'Shield deposit waiting',
      `planId=${plan.planId}`,
      `phase=${plan.phase}`,
      `status=${normalizeStatus(status.status)}`,
      ...(status.code ? [`code=${status.code}`] : []),
      `originStatus=${originStatus}`,
      `hasSettledAmount=${hasSettledAmount}`,
      `meetsMinimum=${meetsMinimum}`
    ].join(' ')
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

function isIntentQuoteExpiry(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !retryableFundingError(error) &&
    /^quote has expired\.?$/i.test(error.message.trim())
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

interface ShieldZcashSubmission {
  readonly origin: string
  readonly payment: ReviewedShieldZcashDeposit
  readonly verifySite: () => Promise<void>
}

export class ConfidentialFundingCoordinator {
  private readonly authenticating = new Map<string, Promise<ConfidentialSession>>()
  private readonly balanceRefreshes = new Map<
    string,
    DedupPromise<readonly ConfidentialBalance[]>
  >()
  private readonly rpcByChain = new Map<string, EvmTransactionRpc & EvmBroadcastRpc>()
  private readonly evmDepositAdapter: ConfidentialDepositAdapter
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
  private readonly externalBalanceRefreshQueues = new Map<string, Promise<void>>()
  private readonly reconciledTerminalExternalDeposits = new Set<string>()
  private readonly prepareQueue = new SerialTaskQueue()
  private readonly reservationQueue = new SerialTaskQueue()
  private readonly externalOrders: ConfidentialExternalOrders
  private readonly quotes: ConfidentialFundingQuotes
  private readonly nativeZecIntents: NativeZecIntentsSwapCoordinator
  private readonly shieldDapp: ShieldDappCoordinator
  private readonly now: () => number
  private readonly createId: () => string

  constructor(private readonly options: ConfidentialFundingCoordinatorOptions) {
    this.now = options.now ?? Date.now
    this.quotes = new ConfidentialFundingQuotes(options, this.now)
    this.externalOrders = new ConfidentialExternalOrders(
      options.api,
      this.quotes,
      options.queryOneClickOrderStatus,
      this.now
    )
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
        if (!requiresSigningInteraction(source)) return undefined
        if (!supportsNativeZecViewerAuthorization(source) || identity.address !== scope.recipient)
          throw new Error('Native ZEC Confidential account is unavailable')
        return {
          chainFamily: identity.kind,
          signingMode: 'public',
          walletAddress: identity.address
        }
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
    this.evmDepositAdapter = new EvmConfidentialDepositAdapter(
      options.signer,
      options.assets,
      chainId => this.requireRpc(chainId)
    )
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
      resolveShieldAccountIdentity: () => this.resolveShieldAccountIdentity(),
      resolveShieldDepositViewer: (scope, identity) =>
        shieldDepositQuoteViewer(
          { keyDomainId: scope.keyDomainId, accountId: scope.accountId },
          identity
        ),
      prepare: (siteFingerprint, value) =>
        this.prepare(value, { dappSiteFingerprint: siteFingerprint }),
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

  private depositAdapter(
    identity: ConfidentialSigningIdentity,
    sourceChainId: string
  ): ConfidentialDepositAdapter {
    if (parseChainId(sourceChainId).namespace === 'near') {
      const adapter = this.options.nearDeposit?.adapter
      if (!adapter || adapter.kind !== 'near') {
        throw new Error('NEAR Shield deposit is unavailable')
      }
      return adapter
    }
    if (!isEvmConfidentialDepositIdentity(identity)) {
      throw new Error('Confidential funding requires an EVM signing chain')
    }
    return this.evmDepositAdapter
  }

  private async ownedNearRefundAccounts(
    identity: ConfidentialSigningIdentity
  ): Promise<readonly string[] | null> {
    if (!this.options.nearDeposit) return null
    try {
      const account = await this.requireNearAccount(identity)
      return account.peaAccountId
        ? [account.mainAccountId, account.peaAccountId]
        : [account.mainAccountId]
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'NEAR Shield deposit requires the active NEAR account'
      ) {
        return null
      }
      throw error
    }
  }

  private async requireNearAccount(
    identity: ConfidentialSigningIdentity
  ): Promise<NearConfidentialAccount> {
    const resolve = this.options.nearDeposit?.resolveAccount
    if (!resolve) throw new Error('NEAR Shield deposit is unavailable')
    const account = await resolve(identity)
    try {
      if (parseNearAccountId(account.mainAccountId) !== account.mainAccountId) {
        throw new Error('invalid')
      }
    } catch {
      throw new Error('NEAR Shield deposit requires the active NEAR account')
    }
    return account
  }

  private async nearDepositRefundAccount(
    identity: ConfidentialSigningIdentity,
    sourceDomain: 'public' | 'private' | 'shield'
  ): Promise<string> {
    const account = await this.requireNearAccount(identity)
    if (sourceDomain === 'private') {
      if (!account.peaAccountId || account.peaAccountId === account.mainAccountId) {
        throw new Error('NEAR Shield deposit requires an Incognito account')
      }
      return account.peaAccountId
    }
    return account.mainAccountId
  }

  private async fundingDestinationAddress(
    input: {
      readonly destination: { readonly chainId: string }
      readonly destinationDomain?: 'public' | 'private' | 'shield'
      readonly externalRecipient?: string
    },
    identity: ConfidentialSigningIdentity
  ): Promise<string> {
    if (input.externalRecipient) return input.externalRecipient
    if (
      parseChainId(input.destination.chainId).namespace === 'near' &&
      (input.destinationDomain === 'public' || input.destinationDomain === 'private')
    ) {
      const account = await this.requireNearAccount(identity)
      if (input.destinationDomain === 'private') {
        if (!account.peaAccountId || account.peaAccountId === account.mainAccountId) {
          throw new Error('NEAR Shield withdraw requires an Incognito account')
        }
        return account.peaAccountId
      }
      return account.mainAccountId
    }
    return input.destinationDomain === 'private'
      ? requireConfidentialPea(identity)
      : identity.address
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
      viewer?.signingMode !== 'public' ||
      viewer.walletAddress !== review.destination.recipient ||
      !sameNativeZecQuoteBinding(input.binding, review.quoteBinding)
    )
      throw new Error('Native ZEC Confidential quote changed. Review again.')

    const identity = await this.resolveShieldAccountIdentity()
    const { chainAccount, keyDomainSource } = identity.context
    if (
      !supportsNativeZecViewerAuthorization(keyDomainSource) ||
      chainAccount.scope.keyDomainId !== input.walletId ||
      chainAccount.scope.accountId !== input.accountId ||
      identity.kind !== viewer.chainFamily ||
      identity.address !== viewer.walletAddress
    )
      throw new Error('Native ZEC Confidential account changed')

    await this.ensureSession(identity, true, expiresAt, {
      purpose: 'confidential-session',
      validate: validateReview
    })
    await validateReview()
    await this.authorizeHardwareOrder(identity, expiresAt, validateReview)
    await validateReview()
    await this.nativeZecIntents.get(review.quoteId)
    if (expiresAt <= this.now())
      throw new Error('Native ZEC Confidential quote expired. Review again.')
  }

  private async authorizeHardwareOrder(
    identity: ConfidentialSigningIdentity,
    expiresAt: number | undefined,
    validateReview: () => Promise<void>
  ): Promise<void> {
    const chainAccount = identity.context.chainAccount
    const { scope } = chainAccount
    const challengeExpiresAt = (challengeExpiresAtMs: number) =>
      Math.min(expiresAt ?? Infinity, challengeExpiresAtMs)
    await this.authorizeOrderOwner(
      {
        network: this.options.network,
        walletId: scope.keyDomainId,
        accountId: scope.accountId,
        viewer:
          identity.kind === 'near'
            ? { chainFamily: 'near', walletAddress: identity.address }
            : { chainFamily: 'evm', signingMode: 'public', walletAddress: identity.address }
      },
      async challenge => {
        const signatureExpiresAt = challengeExpiresAt(challenge.expiresAt)
        if (identity.kind === 'near') {
          if (!challenge.near) throw new Error('Confidential order status challenge is invalid')
          return this.options.signer.signNearOrderStatus({
            identity,
            chainId: chainAccount.scope.chainId,
            message: challenge.message,
            recipient: challenge.near.recipient,
            nonce: challenge.near.nonce,
            expiresAt: signatureExpiresAt,
            validate: validateReview
          })
        }
        const signature = await this.options.signer.signPersonalMessage({
          identity,
          chainId: scope.chainId,
          payload: challenge.message,
          expiresAt: signatureExpiresAt,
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
    if (catalog && asset.asset.namespace === 'nep141') {
      // A NEAR fungible token is bound from the selected catalog row. Native NEAR stays
      // on the wrap.near mapping because its wallet asset is not an NEP-141 id.
      const token = catalog.find(item => item.assetId === source.protocolAssetId)
      return Boolean(
        token &&
        !isDeprecatedIntentsToken(token) &&
        token.blockchain.trim().toLowerCase() === 'near' &&
        token.decimals === asset.metadata.decimals &&
        source.chainId === 'near:mainnet' &&
        nearOperationWalletAssetId(token.assetId) === source.assetId
      )
    }
    return this.options.assetMappings.some(
      mapping =>
        mapping.assetId === source.assetId && mapping.protocolAssetId === source.protocolAssetId
    )
  }

  private hasConfidentialProtocolMapping(
    assetId: string,
    protocolAssetId: string,
    operation?: string
  ): boolean {
    return (
      this.options.assetMappings.some(
        mapping => mapping.assetId === assetId && mapping.protocolAssetId === protocolAssetId
      ) ||
      nearCatalogProtocolMapped(assetId, protocolAssetId) ||
      ((operation === 'cluster' || operation === 'deposit') &&
        readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG) &&
        isNearWrappedProtocolAsset(assetId, protocolAssetId))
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
        this.hasConfidentialProtocolMapping(route.assetId, route.protocolAssetId, input.operation)
      )
    })
  }

  private async createExternalDepositExclusive(
    input: CreateExternalShieldDepositInput,
    dappSiteFingerprint: string | undefined,
    setStage: (stage: ExternalShieldDepositFailureStage) => void
  ): Promise<ExternalShieldDeposit> {
    const {
      chain,
      isZcash,
      isNear,
      isSolana,
      asset,
      requestedAmountRaw,
      minimumMode,
      slippageBps,
      token
    } = validateExternalShieldDepositRequest(input, {
      network: this.options.network,
      assets: this.options.assets,
      assetMappings: this.options.assetMappings,
      protocolTokens: this.options.protocolTokens,
      getProtocolTokens: this.options.getProtocolTokens,
      evmNetworks: this.options.evmNetworks,
      hasExternalDepositAsset: source => this.hasExternalDepositAsset(source)
    })
    let refundAddress = input.refundAddress.trim()
    let manualOriginRefund = false
    if (isNear) {
      try {
        refundAddress = parseNearOriginRefundAccount(refundAddress)
      } catch {
        throw new Error('External Shield deposit refund address is invalid')
      }
    } else if (isSolana) {
      if (!isValidExternalRecipient(refundAddress, chain.id, input.network)) {
        throw new Error('External Shield deposit refund address is invalid')
      }
      if (await this.options.isOwnSolanaAddress?.(input, refundAddress)) {
        manualOriginRefund = false
      } else if (
        this.options.isOwnSolanaAddress &&
        this.options.accountHasSolanaAddress &&
        !(await this.options.accountHasSolanaAddress(input))
      ) {
        manualOriginRefund = true
      } else {
        throw new Error('External Shield deposit refund address is invalid')
      }
    } else if (isZcash) {
      try {
        if (parseZcashAddress(refundAddress, input.network).scheme !== 'zcash-transparent-p2pkh') {
          throw new Error('scheme')
        }
      } catch {
        throw new Error('External Shield deposit requires a transparent Zcash refund address')
      }
      const active = await this.options.getNativeZecActiveAccount?.()
      if (
        !active ||
        active.network !== input.network ||
        active.walletId !== input.keyDomainId ||
        active.accountId !== input.accountId
      ) {
        throw new Error('External Shield deposit requires a transparent Zcash refund address')
      }
      const ownsZcash = active.refundAddresses.length > 0
      if (ownsZcash && !active.refundAddresses.includes(refundAddress)) {
        throw new Error('External Shield deposit requires a transparent Zcash refund address')
      }
      manualOriginRefund = !ownsZcash
    } else if (!isAddress(refundAddress) || /^0x0{40}$/i.test(refundAddress)) {
      throw new Error('External Shield deposit refund address is invalid')
    }
    setStage('account')
    // The Shield principal owns signerId, recipient, viewer, and the session.
    // The source chain only supplies refundTo. A wallet with no account on an
    // EVM source chain still quotes as its Shield principal.
    const identity = await this.resolveShieldAccountIdentity()
    if (chain.namespace === 'eip155') {
      try {
        await this.options.signer.resolveIdentity(chain.id)
      } catch (error) {
        if (!evmShieldAccountUnavailable(error)) throw error
        manualOriginRefund = true
      }
    }
    if (isNear) {
      const owned = await this.ownedNearRefundAccounts(identity)
      if (owned && !owned.includes(refundAddress)) {
        throw new Error('External Shield deposit refund address is invalid')
      }
      // Named refunds must already exist. Unused implicit accounts can still receive.
      if (
        !owned &&
        !isNearImplicitAccountId(refundAddress) &&
        this.options.nearAccountExists &&
        !(await this.options.nearAccountExists(refundAddress))
      ) {
        throw new Error('NEAR refund account was not found')
      }
    }
    if (
      identity.context.chainAccount.scope.keyDomainId !== input.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== input.accountId
    ) {
      throw new Error('External Shield deposit Account changed')
    }
    // Reuse only the open deposit for this exact request id. That covers a retry
    // of the same call. A new Receive click uses a new id and creates a new record.
    const existing = input.requestId
      ? findReusableExternalShieldDeposit(await this.options.store.listExternalDeposits(), input, {
          refundAddress,
          slippageBps,
          signerId: identity.address,
          dappSiteFingerprint,
          now: this.now
        })
      : undefined
    if (existing) return existing
    const viewer = await resolveExternalShieldOrderViewer({
      isZcash,
      isSolana,
      manualOriginRefund,
      refundAddress,
      resolveShieldViewer: () => shieldDepositQuoteViewer(input, identity)
    })
    setStage('quote')
    const { quote, amountRaw, expiresAt } = await this.externalOrders.quote({
      input,
      chain,
      isZcash,
      isNear,
      isSolana,
      requestedAmountRaw,
      refundAddress,
      slippageBps,
      sourceDecimals: asset.metadata.decimals,
      signerId: identity.address,
      viewer
    })
    assertExternalShieldAddressUnused(
      await this.options.store.listExternalDeposits(),
      input,
      quote,
      isZcash || isSolana
    )
    setStage('account')
    const currentIdentity = await this.resolveShieldAccountIdentity()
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
      requiresSigningInteraction(currentIdentity.context.keyDomainSource) &&
      quote.oneClickOrder?.viewer?.chainFamily === 'evm' &&
      quote.oneClickOrder.viewer.walletAddress.toLowerCase() ===
        currentIdentity.address.toLowerCase()
    ) {
      await this.authorizeHardwareOrder(currentIdentity, expiresAt, async () => {
        const signingIdentity = await this.resolveShieldAccountIdentity()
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
    const activeIdentity = await this.resolveShieldAccountIdentity()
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
    const record = buildExternalShieldDeposit({
      input,
      depositId,
      createdAt,
      amountRaw,
      expiresAt,
      quote,
      isNear,
      minimumMode,
      refundAddress,
      sourceSymbol: token?.symbol ?? asset.metadata.symbol,
      sourceDecimals: asset.metadata.decimals,
      signerId: identity.address,
      slippageBps,
      dappSiteFingerprint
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
        const status = await this.externalOrders.readExternalDepositProviderStatus(record, force)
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
        const status = await this.externalOrders.readExternalDepositProviderStatus(record, force)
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
    const status = await this.externalOrders.readExternalDepositProviderStatus(record, force)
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
        const identity = await this.resolveShieldAccountIdentity()
        if (
          identity.context.chainAccount.scope.keyDomainId !== record.keyDomainId ||
          identity.context.chainAccount.scope.accountId !== record.accountId ||
          identity.address !== record.signerId
        )
          return record
        if (requiresSigningInteraction(identity.context.keyDomainSource)) return record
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
        requestedAt,
        record.signerId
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
  ): Promise<FundingNetworkFee | null>
  async preview(value: PrepareConfidentialFundingInput, clusterFeeOnly = false) {
    const input = await this.parseInput(value)
    const allowedPreviewOperations: readonly string[] = clusterFeeOnly
      ? ['cluster', 'deposit', 'withdraw', 'swap']
      : ['cluster', 'deposit', 'withdraw', 'swap']
    if (
      !input.operation ||
      !allowedPreviewOperations.includes(input.operation) ||
      (input.operation === 'deposit' &&
        !input.source.chainId.startsWith('eip155:') &&
        !input.source.chainId.startsWith('near:'))
    ) {
      throw new Error('Confidential preview route is invalid')
    }
    const { sourceIdentity, destinationIdentity, sourceSigningChain } =
      await this.resolveDirectFundingIdentities(input)
    this.assertSameAccount(sourceIdentity, destinationIdentity)
    if (
      input.network !== this.options.network ||
      input.keyDomainId !== sourceIdentity.context.chainAccount.scope.keyDomainId ||
      input.accountId !== sourceIdentity.context.chainAccount.scope.accountId
    ) {
      throw new Error('Confidential funding account or network changed')
    }
    if (input.operation === 'cluster' && input.sourceDomain === 'shield') {
      const sessionIdentity = this.isNearIncognitoCluster(input)
        ? await this.nearClusterPrincipal(
            sourceIdentity,
            await this.requireNearAccount(sourceIdentity)
          )
        : sourceIdentity
      const session = await this.options.store.getSession(
        input.network,
        input.keyDomainId,
        input.accountId,
        sessionIdentity.address
      )
      if (!session || session.expiresAt <= this.now() + SESSION_REFRESH_BUFFER_MS) {
        throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
      }
    }
    if (clusterFeeOnly) {
      const nearAdapter = this.options.nearDeposit?.adapter
      const estimateNearFee = nearAdapter?.estimateNetworkFee?.bind(nearAdapter)
      return previewFundingNetworkFee(input, sourceSigningChain, {
        assets: this.options.assets,
        now: this.now,
        getQuote: () => this.clusterDepositQuote(input, sourceIdentity, 'prefetch'),
        getEvmRpc: () => this.requireRpc(sourceSigningChain),
        chainAccount: sourceIdentity.context.chainAccount,
        privateExecutionAccount: () => ({
          kind: 'pea',
          address: requireConfidentialPea(sourceIdentity),
          addressIndex: sourceIdentity.addressIndex
        }),
        estimateNearFee: estimateNearFee
          ? fields => estimateNearFee({ ...fields, identity: sourceIdentity })
          : undefined,
        assertCurrentAccount: async () => {
          this.assertSameAccount(
            sourceIdentity,
            await this.options.signer.resolveIdentity(sourceSigningChain)
          )
        }
      })
    }
    if (input.operation === 'cluster') {
      return this.previewCluster(input, sourceIdentity, destinationIdentity, sourceSigningChain)
    }
    if (input.operation === 'deposit') {
      return this.previewDeposit(input, sourceIdentity)
    }
    const recipient = await this.fundingDestinationAddress(input, destinationIdentity)
    const nearShieldPrincipal = await this.nearDirectShieldPrincipal(sourceIdentity, input)
    const quote = await this.quotes.quoteDirectFundingPreview(
      input,
      recipient,
      (nearShieldPrincipal ?? sourceIdentity).address
    )
    const currentIdentity = spendsShieldBalance(input)
      ? await this.resolveShieldAccountIdentity()
      : await this.options.signer.resolveIdentity(sourceSigningChain)
    this.assertSameAccount(sourceIdentity, currentIdentity)
    return projectDirectFundingPreview(quote, this.now())
  }

  private async nearClusterPlan(
    input: ClusterFundingInput,
    identity: ConfidentialSigningIdentity
  ): Promise<NearIncognitoClusterPlan | null> {
    if (parseChainId(input.source.chainId).namespace !== 'near') return null
    if (input.source.chainId !== input.destination.chainId) throw new Error(NEAR_MOVE_UNAVAILABLE)
    let account: NearConfidentialAccount
    try {
      account = await this.requireNearAccount(identity)
    } catch (error) {
      if (error instanceof Error && error.message === 'NEAR Shield deposit is unavailable') {
        throw new Error(NEAR_MOVE_UNAVAILABLE)
      }
      throw error
    }
    const principal = await this.nearClusterPrincipal(identity, account)
    const planned = planNearIncognitoCluster({
      network: input.network,
      enabledFlags: readEnabledChainFeatureFlags(),
      from: input.sourceDomain,
      to: input.destinationDomain,
      mainAccountId: account.mainAccountId,
      peaAccountId: account.peaAccountId,
      accountIndex: account.accountIndex,
      walletSource: account.walletSource
        ? { ...identity.context.keyDomainSource, ...account.walletSource }
        : null,
      confidentialPrincipal: principal.address,
      originAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      amountRaw: input.source.amountRaw,
      slippageBps: input.slippageBps,
      implicitAccountOnChain: false
    })
    if (!planned.ok) throw new Error(planned.error)
    if (
      planned.signerId !== principal.address ||
      (principal.kind === 'evm'
        ? planned.intentStandard !== 'erc191' || planned.signerChainFamily !== 'evm'
        : planned.intentStandard !== 'nep413' || planned.signerChainFamily !== 'near')
    ) {
      throw new Error('Confidential funding account or network changed')
    }
    return planned
  }

  private async previewCluster(
    input: ClusterFundingInput,
    sourceIdentity: ConfidentialSigningIdentity,
    destinationIdentity: ConfidentialSigningIdentity,
    sourceSigningChain: ChainId
  ): Promise<ConfidentialFundingPreview> {
    const near = await this.nearClusterPlan(input, sourceIdentity)
    const destinationAddress =
      near?.withdrawRecipient ??
      (input.destinationDomain === 'private'
        ? requireConfidentialPea(destinationIdentity)
        : destinationIdentity.address)
    const principal = await this.resolveShieldAccountIdentity()
    let depositQuote: ConfidentialQuote | undefined
    if (input.sourceDomain !== 'shield') {
      if (near) {
        const binding = clusterDepositBinding(input, near.signerId, near.refundTo)
        depositQuote = await this.quotes.quoteBound({
          ...binding,
          referral: NOIR_RECEIVE_REFERRAL,
          dry: true
        })
        this.quotes.assertQuoteBinding(depositQuote, binding)
      } else {
        depositQuote = await this.clusterDepositQuote(input, sourceIdentity, 'prefetch', principal)
      }
    }
    let withdrawSigner = near?.signerId ?? principal.address
    if (input.sourceDomain === 'shield') {
      const preferred = this.isNearIncognitoCluster(input)
        ? await this.nearClusterPrincipal(
            sourceIdentity,
            await this.requireNearAccount(sourceIdentity)
          )
        : sourceIdentity
      const selected = await this.selectShieldConfidentialSpend({
        preferred,
        near: () => this.nearExecutionIdentity(sourceIdentity),
        protocolAssetId: input.source.protocolAssetId,
        amountRaw: input.source.amountRaw,
        plans: (await this.options.store.listPlans()).filter(
          plan =>
            plan.network === input.network &&
            plan.keyDomainId === input.keyDomainId &&
            plan.accountId === input.accountId
        )
      })
      withdrawSigner = selected.identity.address
    }
    const previews = await this.quotes.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw: depositQuote?.quote.amountOut ?? input.source.amountRaw,
      signerId: withdrawSigner,
      recipient: destinationAddress,
      slippageBps: input.slippageBps,
      settlement: 'cluster'
    })
    const currentIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    this.assertSameAccount(sourceIdentity, currentIdentity)
    return projectClusterFundingPreview(depositQuote, previews, this.now())
  }

  private async previewDeposit(
    input: PrepareConfidentialFundingInput,
    sourceIdentity: ConfidentialSigningIdentity
  ): Promise<ConfidentialFundingPreview> {
    const depositQuote = await this.clusterDepositQuote(input, sourceIdentity, 'prefetch')
    const currentIdentity = await this.options.signer.resolveIdentity(
      parseChainId(input.source.chainId).id
    )
    this.assertSameAccount(sourceIdentity, currentIdentity)
    return projectDepositFundingPreview(depositQuote, this.now())
  }

  private async clusterDepositQuote(
    input: PrepareConfidentialFundingInput,
    identity: ConfidentialSigningIdentity,
    mode: 'prefetch' | 'review',
    resolvedPrincipal?: ConfidentialSigningIdentity
  ): Promise<ConfidentialQuote> {
    if (input.operation !== 'cluster' && input.operation !== 'deposit')
      throw new Error('Invalid deposit route')
    const near = input.operation === 'cluster' ? await this.nearClusterPlan(input, identity) : null
    const principal = resolvedPrincipal ?? (await this.resolveShieldAccountIdentity())
    const binding = clusterDepositBinding(
      input,
      near?.signerId ?? principal.address,
      near?.refundTo ??
        (input.sourceDomain === 'private'
          ? requireConfidentialPea(identity).toLowerCase()
          : identity.address)
    )
    const referral = NOIR_RECEIVE_REFERRAL
    const principalViewer = shieldPrincipalViewer(principal)
    let depositViewer: OneClickViewer
    if (!near) {
      depositViewer = await shieldDepositQuoteViewer(
        { keyDomainId: input.keyDomainId, accountId: input.accountId },
        principal
      )
    } else if (principalViewer.chainFamily === 'evm') {
      // A PEA refundTo is never remapped to EVM, so a blocked NEAR key must
      // quote the EVM confidential principal as the 1Click order owner.
      const choice = await loadConfidentialViewerChoice({
        walletId: input.keyDomainId,
        accountId: input.accountId,
        nearAccountId: identity.kind === 'near' ? identity.address : null
      }).catch(() => null)
      depositViewer = choice?.blocked
        ? principalViewer
        : { chainFamily: 'near', walletAddress: binding.refundTo }
    } else {
      depositViewer = { chainFamily: 'near', walletAddress: binding.refundTo }
    }
    return this.quotes.clusterDepositQuote(
      input,
      identity.addressIndex,
      binding,
      referral,
      depositViewer,
      mode
    )
  }

  async prepare(
    value: PrepareConfidentialFundingInput,
    options?: Readonly<{ recoverSoftwareAuthorization?: boolean; dappSiteFingerprint?: string }>
  ): Promise<ConfidentialFundingReview> {
    return this.prepareQueue.run(() =>
      this.prepareExclusive(
        value,
        options?.recoverSoftwareAuthorization === true,
        options?.dappSiteFingerprint
      )
    )
  }

  private async prepareExclusive(
    value: PrepareConfidentialFundingInput,
    recoverSoftwareAuthorization: boolean,
    dappSiteFingerprint?: string
  ): Promise<ConfidentialFundingReview> {
    const input = await this.parseInput(value)
    if (
      input.externalRecipient !== undefined &&
      parseChainId(input.destination.chainId).namespace === 'solana' &&
      (input.operation === undefined ||
        !(await this.options.isOwnSolanaAddress?.(input, input.externalRecipient)))
    ) {
      throw new Error('Shield withdrawal recipient is invalid')
    }
    const { sourceIdentity, destinationIdentity } = await this.resolveDirectFundingIdentities(input)
    this.assertSameAccount(sourceIdentity, destinationIdentity)
    if (sourceIdentity.kind === 'near') {
      await this.options.signer.assertNamedAccountSigningKey()
    }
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
          : this.prepareDirect(
              input,
              sourceIdentity,
              destinationIdentity,
              recoverSoftwareAuthorization,
              dappSiteFingerprint
            )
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
        await this.depositAdapter(sourceIdentity, expired.source.chainId)
          .cancelDeposit({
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
        await this.depositAdapter(sourceIdentity, unsigned.source.chainId)
          .cancelDeposit({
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

    const principal = await this.resolveShieldAccountIdentity()
    const session = await this.readUsableSession(principal)
    // The approved source is the Main account. Existing Confidential funds are
    // tracked as the baseline and must never replace this transfer's deposit.
    const balances = session
      ? await this.readAndCacheBalances(principal, session.accessToken)
      : Object.freeze([])
    const baseline = getConfidentialAvailableForAsset(balances, input.source.protocolAssetId) ?? '0'
    const requiresDeposit = true
    const depositViewer = await shieldDepositQuoteViewer(
      {
        keyDomainId: sourceIdentity.context.chainAccount.scope.keyDomainId,
        accountId: sourceIdentity.context.chainAccount.scope.accountId
      },
      principal
    )
    const depositQuote = await this.quotes.quoteLegacyDeposit(
      input,
      principal.address,
      sourceIdentity.address,
      depositViewer
    )
    const spendRaw = depositQuote.quote.amountOut
    const previews = await this.quotes.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw,
      signerId: principal.address,
      recipient: requireConfidentialPea(destinationIdentity),
      slippageBps: input.slippageBps
    })

    const preparedDeposit: ConfidentialFundingPlan['preparedDeposit'] = await this.depositAdapter(
      sourceIdentity,
      input.source.chainId
    ).prepareDeposit({
      identity: sourceIdentity,
      chainId: input.source.chainId,
      assetId: input.source.assetId,
      recipient: depositQuote.quote.depositAddress,
      amountRaw: input.source.amountRaw,
      originAssetId: input.source.protocolAssetId,
      ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {}),
      ...(input.stationPaysGas === true ? { stationPaysGas: true } : {}),
      ...(input.feeSelection ? { feeSelection: input.feeSelection } : { feeTier: input.feeTier })
    })

    const planId = input.reservedPlanId ?? this.createId()
    const createdAt = this.now()
    const plan = await buildLegacyFundingPlan({
      input,
      planId,
      createdAt,
      dedupKey,
      destinationAddress: requireConfidentialPea(destinationIdentity),
      sourceAddress: sourceIdentity.address,
      baseline,
      preparedDeposit,
      depositQuote,
      previews,
      signerId: principal.address,
      addressIndex: principal.addressIndex,
      requiresDeposit,
      scope: { network: this.options.network, ...sourceIdentity.context.chainAccount.scope }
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
    recoverSoftwareAuthorization: boolean,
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
        await this.depositAdapter(sourceIdentity, expired.source.chainId)
          .cancelDeposit({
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
    const shieldWithdraw = input.operation === 'withdraw' && input.sourceDomain === 'shield'
    // The confidential principal owns the Shield balance and quote recipient.
    // The source-chain account only sends the deposit and receives a refund.
    const confidentialIdentity =
      input.operation === 'deposit' ? await this.resolveShieldAccountIdentity() : sourceIdentity
    // A same-chain NEAR unshield is signed by that principal. The route identity
    // is only the NEAR account that receives the withdrawal.
    const nearShieldPrincipal = await this.nearDirectShieldPrincipal(sourceIdentity, input)
    const selected = shieldWithdraw
      ? await this.selectShieldConfidentialSpend({
          preferred: nearShieldPrincipal ?? sourceIdentity,
          near: () => this.nearExecutionIdentity(sourceIdentity),
          protocolAssetId: input.source.protocolAssetId,
          amountRaw: input.source.amountRaw,
          plans,
          allowSoftwareAuthorization: recoverSoftwareAuthorization || nearShieldPrincipal !== null
        })
      : null
    const sessionIdentity = selected?.identity ?? confidentialIdentity
    let baseline = '0'
    if (!isDeposit) {
      const canAuthenticate =
        recoverSoftwareAuthorization &&
        input.operation === 'swap' &&
        !requiresSigningInteraction(sessionIdentity.context.keyDomainSource)
      const session =
        selected?.session ?? (await this.ensureSession(sessionIdentity, canAuthenticate))
      if (!session) throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
      const balances =
        selected?.balances ??
        (await this.readAndCacheBalances(sessionIdentity, session.accessToken))
      baseline = getConfidentialAvailableForAsset(balances, input.source.protocolAssetId) ?? '0'
    }
    const spendIdentity = selected?.identity ?? confidentialIdentity
    const sourceAddress =
      input.sourceDomain === 'private'
        ? requireConfidentialPea(sourceIdentity).toLowerCase()
        : sourceIdentity.address
    const isConfidentialTransfer = input.operation === 'confidential-transfer'
    // Cross-chain confidential transfers may credit the same account on a different chain.
    if (
      isConfidentialTransfer &&
      input.confidentialRecipient?.toLowerCase() === sourceIdentity.address.toLowerCase() &&
      input.source.chainId === input.destination.chainId
    ) {
      throw new Error('Shield recipient account is invalid.')
    }
    const destinationAddress = isConfidentialTransfer
      ? input.confidentialRecipient!
      : await this.fundingDestinationAddress(input, destinationIdentity)
    const depositRefundTo =
      isDeposit && parseChainId(input.source.chainId).namespace === 'near'
        ? await this.nearDepositRefundAccount(sourceIdentity, input.sourceDomain)
        : sourceAddress
    const quotedAmount = this.quotes.quotedFundingAmount(input)
    if (!isDeposit) {
      assertUnreservedBalance(
        plans,
        this.now(),
        input.source.protocolAssetId,
        input.source.amountRaw,
        baseline,
        undefined,
        spendIdentity.address
      )
    }
    const { quote, spendRaw } = await this.quotes.quoteDirectFundingReview(input, {
      signerId: spendIdentity.address,
      destinationAddress,
      depositRefundTo,
      quotedAmount,
      spendViewer: confidentialSpendViewer(spendIdentity),
      resolveDepositViewer: () => shieldDepositQuoteViewer(input, spendIdentity),
      quoteEvmDeposit: () =>
        this.clusterDepositQuote(input, sourceIdentity, 'review', spendIdentity)
    })
    if (quotedAmount.swapType === 'EXACT_OUTPUT' && !isDeposit) {
      if (BigInt(spendRaw) < BigInt(input.source.amountRaw)) {
        throw new Error('Confidential quote input does not cover the recipient amount')
      }
      assertUnreservedBalance(
        plans,
        this.now(),
        input.source.protocolAssetId,
        spendRaw,
        baseline,
        undefined,
        spendIdentity.address
      )
    }

    const preparedDeposit = isDeposit
      ? await this.depositAdapter(sourceIdentity, input.source.chainId).prepareDeposit({
          identity: sourceIdentity,
          chainId: parseChainId(input.source.chainId).id,
          assetId: input.source.assetId,
          recipient: quote.quote.depositAddress,
          amountRaw: input.source.amountRaw,
          originAssetId: input.source.protocolAssetId,
          sourceDomain: input.sourceDomain === 'private' ? 'private' : 'public',
          ...(input.feeSelection
            ? { feeSelection: input.feeSelection }
            : { feeTier: input.feeTier }),
          ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {}),
          ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
        })
      : undefined
    const createdAt = this.now()
    const planId = input.reservedPlanId ?? this.createId()
    const plan = await buildDirectFundingPlan({
      input,
      planId,
      createdAt,
      dedupKey,
      destinationAddress,
      sourceAddress: isDeposit ? sourceAddress : sourceIdentity.address,
      baseline,
      preparedDeposit,
      isDeposit,
      quote,
      spendRaw,
      signerId: spendIdentity.address,
      addressIndex: spendIdentity.addressIndex,
      dappSiteFingerprint,
      now: this.now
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
    let spendIdentity: ConfidentialSigningIdentity | null = null
    if (!requiresDeposit) {
      const preferred = this.isNearIncognitoCluster(input)
        ? await this.nearClusterPrincipal(
            sourceIdentity,
            await this.requireNearAccount(sourceIdentity)
          )
        : sourceIdentity
      const selected = await this.selectShieldConfidentialSpend({
        preferred,
        near: () => this.nearExecutionIdentity(sourceIdentity),
        protocolAssetId: input.source.protocolAssetId,
        amountRaw: input.source.amountRaw,
        plans: accountPlans
      })
      spendIdentity = selected.identity
      baseline =
        getConfidentialAvailableForAsset(selected.balances, input.source.protocolAssetId) ?? '0'
      assertUnreservedBalance(
        accountPlans,
        this.now(),
        input.source.protocolAssetId,
        input.source.amountRaw,
        baseline,
        undefined,
        spendIdentity.address
      )
    }
    const near = await this.nearClusterPlan(input, sourceIdentity)
    const sourceAddress =
      near?.sourceAddress ??
      (input.sourceDomain === 'private'
        ? requireConfidentialPea(sourceIdentity).toLowerCase()
        : sourceIdentity.address)
    const destinationAddress =
      near?.destinationAddress ??
      (input.destinationDomain === 'private'
        ? requireConfidentialPea(destinationIdentity)
        : destinationIdentity.address)
    const depositQuote = requiresDeposit
      ? await this.clusterDepositQuote(input, sourceIdentity, 'review')
      : undefined
    const spendRaw = depositQuote?.quote.amountOut ?? input.source.amountRaw
    const clusterPrincipal = await this.resolveShieldAccountIdentity()
    const withdrawSigner = spendIdentity?.address ?? near?.signerId ?? clusterPrincipal.address
    const previews = await this.quotes.prepareWithdrawPreviews({
      sourceAsset: input.source.protocolAssetId,
      destinationAsset: input.destination.protocolAssetId,
      spendRaw,
      signerId: withdrawSigner,
      recipient: destinationAddress,
      slippageBps: input.slippageBps,
      settlement: 'cluster'
    })
    const preparedDeposit = depositQuote
      ? await this.depositAdapter(sourceIdentity, input.source.chainId).prepareDeposit({
          identity: sourceIdentity,
          chainId: parseChainId(input.source.chainId).id,
          assetId: input.source.assetId,
          recipient: depositQuote.quote.depositAddress,
          amountRaw: input.source.amountRaw,
          originAssetId: input.source.protocolAssetId,
          sourceDomain: input.sourceDomain as 'public' | 'private',
          ...(input.feeSelection
            ? { feeSelection: input.feeSelection }
            : { feeTier: input.feeTier }),
          ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {}),
          ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
        })
      : undefined
    const createdAt = this.now()
    const planId = input.reservedPlanId ?? this.createId()
    const plan = await buildClusterFundingPlan({
      input,
      planId,
      createdAt,
      dedupKey,
      destinationAddress,
      sourceAddress,
      baseline,
      preparedDeposit,
      depositQuote,
      previews,
      withdrawSigner,
      addressIndex: spendIdentity?.addressIndex ?? clusterPrincipal.addressIndex,
      requiresDeposit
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
    if (identity.kind === 'near') {
      await this.options.signer.assertNamedAccountSigningKey()
    }
    const depositIdentity = plan.requiresDeposit
      ? await this.resolveDepositExecutionIdentity(plan)
      : identity
    const needsInteraction = requiresSigningInteraction(identity.context.keyDomainSource)
    const resumingUnsigned = plan.phase === 'needs-auth' && isUnsignedDirectWithdraw(plan)
    if (needsInteraction && resumingUnsigned) {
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
      this.quotes.assertQuoteBinding(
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
    await this.ensureSession(identity, true, needsInteraction ? approvalExpiresAt : undefined)
    const hardwareDepositViewer = this.nearHardwareDepositViewer(plan, depositIdentity)
    const authorizeAfterBroadcast = plan.phase === 'prepared' && hardwareDepositViewer !== null
    if (
      needsInteraction &&
      needsOneClickOwnerStatus(plan) &&
      !authorizeAfterBroadcast &&
      hardwareDepositViewer === null
    ) {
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
    if (needsInteraction && approvalExpiresAt !== undefined && approvalExpiresAt <= this.now()) {
      throw new Error('Confidential funding approval expired. Review the transfer again.')
    }
    if (
      plan.operation === 'cluster' &&
      this.confidentialPlanSignerFamily(plan) === 'evm' &&
      (plan.phase === 'prepared' || needsInteraction)
    ) {
      diagnostic.stage = 'history-authorization'
      try {
        await this.ensureOrderHistoryToken(plan, true, approvalExpiresAt)
      } catch (error) {
        if (definitiveHistoryAuthRejection(error)) {
          if (plan.preparedDeposit) {
            await this.depositAdapter(depositIdentity, plan.source.chainId)
              .cancelDeposit({
                identity: depositIdentity,
                commandId: plan.preparedDeposit.commandId
              })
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
      if (needsInteraction && resumePhase === 'submitting' && plan.operation !== 'cluster') {
        await validatedFrozenRequest(plan)
        const recovery = await this.recoverMissingOwnerOrder(plan, true)
        if (recovery.action === 'stop') return recovery.plan
        if (recovery.action === 'wait') return plan
        if (recovery.action === 'retry') plan = recovery.plan
      }
      if (needsInteraction && resumePhase === 'signing-withdraws') {
        diagnostic.stage = 'intent-signing'
        plan = await this.signAndFreezeWithdraws(plan, approvalExpiresAt)
        diagnostic.stage = 'monitoring'
        await this.scheduleMonitoring()
        void this.continuePlan(plan.planId)
        return plan
      }
      if (
        needsInteraction &&
        (resumePhase === 'deposit-signed' || resumePhase === 'deposit-confirming') &&
        this.nearHardwareDepositViewer(plan, depositIdentity)
      ) {
        diagnostic.stage = 'order-status-authorization'
        await this.authorizeNearHardwareDepositStatus(plan, depositIdentity)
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
    if (needsInteraction && plan.approvalExpiresAt <= this.now()) {
      throw new Error('Confidential funding approval expired. Review the transfer again.')
    }
    diagnostic.stage = 'plan-authorization'
    plan = await this.updatePlan(plan, { phase: 'authorized' })

    if (!plan.requiresDeposit) {
      if (isDirectWithdraw(plan) || plan.operation === 'cluster') {
        diagnostic.stage = 'intent-signing'
        plan = await this.updatePlan(plan, { phase: 'signing-withdraws' })
        try {
          plan = await this.signAndFreezeWithdraws(
            plan,
            needsInteraction ? approvalExpiresAt : undefined
          )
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
    let signed: Awaited<ReturnType<ConfidentialDepositAdapter['confirmDeposit']>>
    try {
      const confirmation = {
        identity: depositIdentity,
        commandId: plan.preparedDeposit.commandId,
        payloadFingerprint: plan.preparedDeposit.payloadFingerprint,
        preparedTransfer: plan.preparedDeposit.preparedTransfer,
        expiresAt: plan.approvalExpiresAt,
        ...(plan.operation === 'deposit' || plan.operation === 'cluster'
          ? { sourceDomain: plan.sourceDomain as 'public' | 'private' }
          : {})
      }
      signed = await this.depositAdapter(depositIdentity, plan.source.chainId).confirmDeposit(
        confirmation
      )
      if (requiresSigningInteraction(depositIdentity.context.keyDomainSource)) {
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
    if (parseChainId(plan.source.chainId).namespace === 'near') {
      diagnostic.stage = 'deposit-broadcast'
      const broadcast = await this.broadcastNearDeposit(plan)
      if (broadcast.phase !== 'deposit-confirming') {
        throw new Error('Confidential funding deposit is signed and will retry broadcasting')
      }
      plan = broadcast
      // A rejected status proof must not unwind a deposit that already broadcast.
      try {
        await this.authorizeNearHardwareDepositStatus(plan, depositIdentity)
      } catch (error) {
        logDevelopmentError(
          '[Confidential Funding] NEAR deposit status authorization failed',
          error
        )
        logger.warn('[Confidential Funding] NEAR deposit status authorization failed')
      }
    } else {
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
    }
    diagnostic.stage = 'monitoring'
    await this.scheduleMonitoring()
    void this.continuePlan(plan.planId)
    return plan
  }

  async ensureDepositOrderStatus(planId: string): Promise<ConfidentialFundingPlan> {
    const plan = await this.requirePlan(planId)
    if (!this.isOpenNearShieldDeposit(plan)) return plan
    await this.requirePlanIdentity(plan)
    const depositIdentity = await this.resolveDepositExecutionIdentity(plan)
    if (this.nearHardwareDepositViewer(plan, depositIdentity)) {
      await this.authorizeNearHardwareDepositStatus(plan, depositIdentity)
    } else if (
      plan.operation !== 'cluster' ||
      requiresSigningInteraction(depositIdentity.context.keyDomainSource) ||
      !this.isNearShieldDepositObservingPhase(plan)
    ) {
      // Software NEAR deposits already poll from the monitor. A hardware
      // cluster whose viewer is neither the main account nor the PEA keeps
      // its saved deposit.
      return plan
    }
    return this.continuePlan(plan.planId)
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

  private async nearExecutionIdentity(
    account: ConfidentialSigningIdentity
  ): Promise<ConfidentialSigningIdentity | null> {
    if (account.kind === 'near' && !isConfidentialEvmSigner(account.address)) return account
    if (this.options.network !== 'mainnet' && this.options.network !== 'testnet') return null
    const near = await this.options.signer
      .resolveIdentity(parseChainId(getNearNetworkConfig(this.options.network).chainId).id)
      .catch(() => null)
    if (
      !near ||
      near.kind !== 'near' ||
      isConfidentialEvmSigner(near.address) ||
      near.context.chainAccount.scope.keyDomainId !==
        account.context.chainAccount.scope.keyDomainId ||
      near.context.chainAccount.scope.accountId !== account.context.chainAccount.scope.accountId
    ) {
      return null
    }
    return near
  }

  // Shield spends one signer. An EVM identity spends its own snapshot even when
  // that snapshot is short. A NEAR-only identity spends its NEAR snapshot.
  private async selectShieldConfidentialSpend(input: {
    readonly preferred: ConfidentialSigningIdentity
    readonly near: () => Promise<ConfidentialSigningIdentity | null>
    readonly protocolAssetId: string
    readonly amountRaw: string
    readonly plans: readonly ConfidentialFundingPlan[]
    readonly excludingPlanId?: string
    readonly allowSoftwareAuthorization?: boolean
  }): Promise<
    Readonly<{
      identity: ConfidentialSigningIdentity
      balances: readonly ConfidentialBalance[]
      session: ConfidentialSession
    }>
  > {
    const preferredSession = await this.ensureSession(
      input.preferred,
      input.allowSoftwareAuthorization === true &&
        !requiresSigningInteraction(input.preferred.context.keyDomainSource)
    )
    if (!preferredSession) throw new Error(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
    const preferredBalances = await this.readAndCacheBalances(
      input.preferred,
      preferredSession.accessToken
    )
    const preferredIsEvm =
      input.preferred.kind === 'evm' || isConfidentialEvmSigner(input.preferred.address)
    if (
      preferredIsEvm ||
      shieldBalanceCovers(
        input.plans,
        this.now(),
        input.protocolAssetId,
        input.amountRaw,
        preferredBalances,
        input.preferred.address,
        input.excludingPlanId
      )
    ) {
      return {
        identity: input.preferred,
        balances: preferredBalances,
        session: preferredSession
      }
    }
    const near = await input.near().catch(() => null)
    if (near && near.address !== input.preferred.address) {
      const nearSession = await this.readUsableSession(near)
      if (nearSession) {
        const nearBalances = await this.readAndCacheBalances(near, nearSession.accessToken)
        if (
          shieldBalanceCovers(
            input.plans,
            this.now(),
            input.protocolAssetId,
            input.amountRaw,
            nearBalances,
            near.address,
            input.excludingPlanId
          )
        ) {
          return { identity: near, balances: nearBalances, session: nearSession }
        }
      }
    }
    return {
      identity: input.preferred,
      balances: preferredBalances,
      session: preferredSession
    }
  }

  private directSpendSigningChainId(
    plan: ConfidentialFundingPlan,
    identity?: ConfidentialSigningIdentity
  ): ChainId {
    if (spendsShieldBalance(plan) && identity) {
      return parseChainId(identity.context.chainAccount.scope.chainId).id
    }
    if (
      !isConfidentialEvmSigner(plan.signerId) &&
      (plan.network === 'mainnet' || plan.network === 'testnet')
    ) {
      return parseChainId(getNearNetworkConfig(plan.network).chainId).id
    }
    const routeChain = confidentialSigningChainId(
      plan.source.chainId,
      plan.destination.chainId,
      plan.network
    )
    // The route id is NEAR, but an EVM principal signs an ERC-191 intent on its own chain.
    if (isConfidentialEvmSigner(plan.signerId) && parseChainId(routeChain).namespace === 'near') {
      return parseChainId(getEvmNetworkConfig(plan.network).chainId).id
    }
    return routeChain
  }

  private async confidentialPortfolioIdentity(scope: {
    readonly keyDomainId: string
    readonly accountId: string
  }): Promise<
    | { readonly kind: 'evm'; readonly identity: ConfidentialSigningIdentity }
    | { readonly kind: 'near'; readonly identity: ConfidentialSigningIdentity }
    | { readonly kind: 'none' }
  > {
    const sameAccount = (identity: ConfidentialSigningIdentity): boolean =>
      identity.context.chainAccount.scope.keyDomainId === scope.keyDomainId &&
      identity.context.chainAccount.scope.accountId === scope.accountId
    const nearChainId = this.nearShieldChainId()
    const loginKind = await this.options.signer.nearShieldLoginKind(nearChainId)
    if (loginKind === 'near') {
      const near = await this.options.signer.resolveIdentity(nearChainId).catch(() => null)
      if (
        near &&
        near.kind === 'near' &&
        !isConfidentialEvmSigner(near.address) &&
        sameAccount(near)
      ) {
        return { kind: 'near', identity: near }
      }
      return { kind: 'none' }
    }
    const firstEvm = this.options.evmNetworks[0]
    if (firstEvm) {
      const identity = await this.options.signer
        .resolveIdentity(parseChainId(firstEvm.chainId).id)
        .catch(() => null)
      if (identity && identity.kind === 'evm' && sameAccount(identity)) {
        return { kind: 'evm', identity }
      }
    }
    if (loginKind === 'evm') return { kind: 'none' }
    const near = await this.options.signer.resolveIdentity(nearChainId).catch(() => null)
    if (
      near &&
      near.kind === 'near' &&
      !isConfidentialEvmSigner(near.address) &&
      sameAccount(near)
    ) {
      return { kind: 'near', identity: near }
    }
    return { kind: 'none' }
  }

  async enrichPortfolio(
    model: PortfolioReadModel,
    refresh: boolean | 'if-stale' = true
  ): Promise<PortfolioReadModel> {
    const readEvmSnapshot = () =>
      this.options.store.getBalanceSnapshot(
        this.options.network,
        model.scope.keyDomainId,
        model.scope.accountId
      )
    const readSignerSnapshots = async () => {
      const listed = await this.options.store
        .listSignerBalanceSnapshots?.(
          this.options.network,
          model.scope.keyDomainId,
          model.scope.accountId
        )
        ?.catch(() => [])
      return (listed ?? []).filter(entry => !isConfidentialEvmSigner(entry.signerId))
    }
    const snapshot = await readEvmSnapshot()
    const signerSnapshots = await readSignerSnapshots()
    const project = async (
      current: typeof snapshot,
      signers: typeof signerSnapshots
    ): Promise<PortfolioReadModel> => {
      const evmKnown = current.known ?? current.fresh ?? current.updatedAt > 0
      const nearGroups = signers.filter(
        entry => entry.snapshot.known ?? entry.snapshot.fresh ?? entry.snapshot.updatedAt > 0
      )
      const included = [...(evmKnown ? [current] : []), ...nearGroups.map(entry => entry.snapshot)]
      const balancesKnown = included.length > 0
      const groups = [
        ...(evmKnown
          ? [{ signerId: CONFIDENTIAL_EVM_BALANCE_SIGNER, balances: current.balances }]
          : []),
        ...nearGroups.map(entry => ({
          signerId: entry.signerId,
          balances: entry.snapshot.balances
        }))
      ]
      const balances = balancesKnown ? combineConfidentialSignerBalances(groups) : null
      const fresh = balancesKnown && included.every(item => item.fresh)
      const updatedAt = balancesKnown ? Math.min(...included.map(item => item.updatedAt)) : 0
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
              freshness: fresh ? 'fresh' : 'stale',
              updatedAt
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
              freshness: fresh ? ('fresh' as const) : ('stale' as const),
              updatedAt
            })
      const accountPlans = holdings.assets.length
        ? (await this.options.store.listPlans()).filter(
            plan =>
              plan.network === this.options.network &&
              plan.keyDomainId === model.scope.keyDomainId &&
              plan.accountId === model.scope.accountId
          )
        : []
      const spendable = holdings.assets.length
        ? shieldSpendableByProtocol(groups, accountPlans, this.now())
        : new Map<string, bigint>()
      const confidential = Object.freeze({
        ...holdings,
        assets: Object.freeze(
          holdings.assets.map(asset =>
            Object.freeze({
              ...asset,
              spendableRaw: (spendable.get(asset.protocolAssetId) ?? 0n).toString()
            })
          )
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
    const hiddenEvmSnapshot = {
      balances: [],
      fresh: false,
      known: false,
      updatedAt: 0
    }
    const knownRows = (rows: typeof signerSnapshots) =>
      rows.filter(
        entry => entry.snapshot.known ?? entry.snapshot.fresh ?? entry.snapshot.updatedAt > 0
      )
    // A cached default snapshot has no NEAR rows to classify, so it does not ask the signer.
    if (!refresh && signerSnapshots.length === 0) return project(snapshot, [])
    const firstEvm = this.options.evmNetworks[0]
    if (refresh && signerSnapshots.length === 0) {
      if (refresh === 'if-stale' && snapshot.fresh) return project(snapshot, [])
      if (!firstEvm) return project(snapshot, [])
      const session = await this.readUsableSessionForScope(
        model.scope.keyDomainId,
        model.scope.accountId
      )
      if (!session) return project(snapshot, [])
    }
    const source = await this.confidentialPortfolioIdentity(model.scope)
    if (source.kind === 'near') {
      const matching = (rows: typeof signerSnapshots) =>
        rows.filter(entry => entry.signerId === source.identity.address)
      const selected = matching(signerSnapshots)
      const selectedKnown = knownRows(selected)
      if (
        !refresh ||
        (refresh === 'if-stale' &&
          selectedKnown.length > 0 &&
          selectedKnown.every(entry => entry.snapshot.fresh))
      ) {
        return project(hiddenEvmSnapshot, selected)
      }
      const nearSession = await this.readUsableSession(source.identity)
      if (nearSession) {
        await this.refreshPortfolioBalances(source.identity, nearSession.accessToken).catch(
          () => null
        )
        const refreshed = await readSignerSnapshots().catch(() => signerSnapshots)
        return project(hiddenEvmSnapshot, matching(refreshed))
      }
      return project(hiddenEvmSnapshot, selected)
    }
    if (source.kind === 'evm') {
      if (!refresh || (refresh === 'if-stale' && snapshot.fresh)) return project(snapshot, [])
      const session = await this.readUsableSessionForScope(
        model.scope.keyDomainId,
        model.scope.accountId
      )
      if (!session) return project(snapshot, [])
      await this.refreshPortfolioBalances(source.identity, session.accessToken).catch(() => null)
      return project(await readEvmSnapshot().catch(() => snapshot), [])
    }
    return project(snapshot, [])
  }

  async resolveShieldAccountViewer(scope: Readonly<{ keyDomainId: string; accountId: string }>) {
    const identity = await this.resolveShieldAccountIdentity()
    if (
      identity.context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== scope.accountId
    ) {
      throw new Error('Active Wallet Account changed')
    }
    if (
      identity.kind === 'evm' &&
      (!isAddress(identity.address) || /^0x0{40}$/i.test(identity.address))
    ) {
      throw new Error('Shield refund account is unavailable')
    }
    return confidentialSpendViewer(identity)
  }

  private async requireConfidentialSession(
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    authorize: boolean,
    allowInteraction = true
  ): Promise<Readonly<{ identity: ConfidentialSigningIdentity; session: ConfidentialSession }>> {
    if (scope.network !== this.options.network) throw new Error('Confidential network changed')
    // A scope-only session read returns the legacy EVM session. Resolve the
    // Shield account first so that session cannot authorize a NEAR principal.
    const identity = await this.resolveShieldAccountIdentity()
    if (!allowInteraction && requiresSigningInteraction(identity.context.keyDomainSource)) {
      throw new Error('Open Shield in Noir Wallet to use this hardware account')
    }
    if (
      identity.context.chainAccount.scope.keyDomainId !== scope.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== scope.accountId
    )
      throw new Error('Active Wallet Account changed')
    const session = authorize
      ? await this.ensureSession(identity, true)
      : await this.readUsableSession(identity)
    if (!session) throw new Error('Confidential authorization is required')
    return Object.freeze({ identity, session })
  }

  async refreshBalances(
    scope: Readonly<{ network: Network; keyDomainId: string; accountId: string }>,
    authorize: boolean,
    notifyPortfolio = false,
    allowInteraction = true
  ): Promise<readonly Readonly<{ tokenId: string; available: string; source: string }>[]> {
    const { identity, session } = await this.requireConfidentialSession(
      scope,
      authorize,
      !authorize || allowInteraction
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
            scope.accountId,
            identity.address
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
              scope.accountId,
              identity.address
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
        await this.requirePlanIdentity(plan)
        const identity = await this.resolveDepositExecutionIdentity(plan)
        await this.depositAdapter(identity, plan.source.chainId)
          .cancelDeposit({ identity, commandId: plan.preparedDeposit.commandId })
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
        if (requiresSigningInteraction(identity?.context.keyDomainSource)) {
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
        const depositIdentity = await this.resolveDepositExecutionIdentity(plan).catch(() => null)
        if (depositIdentity) {
          await this.depositAdapter(depositIdentity, plan.source.chainId)
            .cancelDeposit({
              identity: depositIdentity,
              commandId: plan.preparedDeposit.commandId
            })
            .catch(() => {})
        }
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
      if (parseChainId(plan.source.chainId).namespace === 'near') {
        const broadcast = await this.broadcastNearDeposit(plan)
        if (broadcast.phase !== 'deposit-confirming') return broadcast
        plan = broadcast
      } else {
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
        if (parseChainId(plan.source.chainId).namespace === 'near') {
          const status = await this.observeNearDeposit(plan, transactionHash)
          if (status === 'failed') {
            return this.updatePlan(plan, { phase: 'failed', errorStatus: 'DEPOSIT_REVERTED' })
          }
        } else {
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
      if (plan.operation === 'deposit' && status) {
        const disposition = shieldDepositDisposition({
          status,
          originFinal: await this.shieldDepositSourceIsFinal(plan),
          balancesReady: balances !== null,
          broadcast: Boolean(plan.preparedDeposit?.transactionHash),
          minimumOutputRaw: plan.minimumOutputRaw
        })
        if (disposition === 'refund' || disposition === 'fail') {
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
            'relay',
            'failed',
            undefined,
            failureCode(normalizedStatus)
          )
          return this.updatePlan(plan, {
            phase,
            ...(status.errorStatus ? { errorStatus: status.errorStatus } : {})
          })
        }
        if (disposition === 'wait' && shieldDepositWaitNeedsHold(status)) {
          const originStatus =
            (
              await this.options.repository.get(
                {
                  keyDomainId: parseKeyDomainId(plan.keyDomainId),
                  accountId: parseAccountId(plan.accountId)
                },
                parseTransactionId(plan.transactionId)
              )
            )?.segments.find(segment => segment.role === 'origin')?.status ?? 'absent'
          logShieldDepositWait(plan, status, originStatus)
          await this.scheduleMonitoring()
          return plan
        }
      } else if (['FAILED', 'REFUNDED', 'EXPIRED', 'CANCELLED'].includes(normalizedStatus)) {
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
          assertUnreservedBalance(
            active,
            this.now(),
            plan.source.protocolAssetId,
            spendRaw,
            available,
            plan.planId,
            plan.signerId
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
      if (requiresSigningInteraction(identity.context.keyDomainSource)) {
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

  private async parseInput(
    value: PrepareConfidentialFundingInput
  ): Promise<ParsedConfidentialFundingInput> {
    await this.assertOwnZcashFundingRecipient(value)
    return parseConfidentialFundingRoute(value, {
      network: this.options.network,
      assets: this.options.assets,
      hasProtocolMapping: (assetId, protocolAssetId, operation) =>
        this.hasConfidentialProtocolMapping(assetId, protocolAssetId, operation),
      hasCurrentAssets: input => this.hasCurrentFundingAssets(input)
    })
  }

  private async signAndFreezeWithdraws(
    plan: ConfidentialFundingPlan,
    approvalExpiresAt?: number
  ): Promise<ConfidentialFundingPlan> {
    if (isDirectWithdraw(plan)) return this.signAndFreezeDirectWithdraw(plan, approvalExpiresAt)
    if (plan.operation === 'cluster') return this.signAndFreezeCluster(plan, approvalExpiresAt)
    const batch = await this.quotes.quoteLegacyWithdraws(plan)
    if (!batch) {
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
      return this.updatePlan(plan, {
        phase: 'failed',
        errorStatus: 'QUOTE_CHANGED'
      })
    }

    const { quotes, formalExpectedRaw, formalMinimumRaw } = batch
    const rows: ConfidentialWithdrawRow[] = []
    const requestRows: ConfidentialWithdrawRequest['withdraws'][number][] = []
    const signingChainId = confidentialSigningChainId(
      plan.source.chainId,
      plan.destination.chainId,
      plan.network
    )
    for (let sequence = 0; sequence < plan.splitSourceAmounts.length; sequence += 1) {
      const sourceAmountRaw = plan.splitSourceAmounts[sequence]
      const quote = quotes[sequence]
      const generated = await this.options.api.generateIntent({
        signerId: plan.signerId,
        depositAddress: quote.quote.depositAddress,
        standard: confidentialIntentStandard(signingChainId)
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
        chainId: signingChainId,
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

  private async signAndFreezeCluster(
    plan: ConfidentialFundingPlan,
    approvalExpiresAt?: number
  ): Promise<ConfidentialFundingPlan> {
    if (plan.frozenRequest) return plan
    const batch = await this.quotes
      .quoteApprovedClusterWithdraws(plan, storedSpendViewer(plan))
      .catch(async error => {
        if (error instanceof ClusterWithdrawFeeUnrepresentable) {
          await this.updatePlan(plan, {
            phase: 'failed',
            resumePhase: undefined,
            errorStatus: 'WITHDRAW_PREPARATION_FAILED'
          })
        }
        throw error
      })
    if (!batch) {
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'relay-failed')
      return this.updatePlan(plan, { phase: 'failed', errorStatus: 'QUOTE_CHANGED' })
    }
    const { quotes } = batch
    const identity = await this.requirePlanIdentity(plan)
    const signingChainId = this.clusterIntentChain(plan, identity)
    const bindings = await Promise.all(
      quotes.map(async (quote, sequence) => {
        const generated = await this.options.api.generateIntent({
          signerId: plan.signerId,
          depositAddress: quote.quote.depositAddress,
          standard: confidentialIntentStandard(signingChainId)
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
    const sourceAsset = this.options.assets.get(plan.source.assetId)
    if (!sourceAsset) throw new Error('Cluster source asset metadata is unavailable')
    const signedPayloads =
      [] as ConfidentialWithdrawRequest['withdraws'][number]['signed_payload'][]
    for (const [sequence, binding] of bindings.entries()) {
      const amountRaw = plan.splitSourceAmounts[sequence]
      if (!amountRaw) throw new Error('Cluster source amount is unavailable')
      signedPayloads.push(
        await this.options.signer.signMessage({
          identity,
          chainId: signingChainId,
          payload: binding.payload,
          expiresAt: Math.min(binding.deadline, approvalExpiresAt ?? Infinity),
          clusterTransfer: {
            sequence: sequence + 1,
            total: bindings.length,
            amountRaw,
            decimals: sourceAsset.metadata.decimals,
            symbol: sourceAsset.metadata.symbol
          }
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
      const viewer = storedSpendViewer(plan)
      const quote = await this.quotes.quoteApprovedDirectSpend(plan, viewer)
      const identity = await this.requirePlanIdentity(plan)
      const signingChainId = this.directSpendSigningChainId(plan, identity)
      const generated = await this.options.api.generateIntent({
        signerId: plan.signerId,
        depositAddress: quote.quote.depositAddress,
        standard: confidentialIntentStandard(signingChainId)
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
      const signedPayload = await this.options.signer.signMessage({
        identity,
        chainId: signingChainId,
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

  private async recoverMissingOwnerOrder(
    plan: ConfidentialFundingPlan,
    interactive = false
  ): Promise<
    | { readonly action: 'continue' }
    | { readonly action: 'wait' }
    | { readonly action: 'stop'; readonly plan: ConfidentialFundingPlan }
    | { readonly action: 'retry'; readonly plan: ConfidentialFundingPlan }
  > {
    const targets = plan.withdraws.filter(
      row =>
        normalizeStatus(row.status) === 'SIGNED' &&
        row.signedPayload !== undefined &&
        !row.oneClickOrder &&
        row.intentHash === undefined &&
        row.transactionHash === undefined
    )
    // Cluster batches settle together. Requoting one child as a direct spend would
    // submit the full amount on a route the batch signature does not cover.
    if (plan.operation === 'cluster' || targets.length === 0) return { action: 'continue' }
    if (targets.some(row => row.deadline <= this.now())) {
      for (const row of targets) {
        await this.applyGraphStatus(
          plan,
          `withdraw:${row.sequence}`,
          'failed',
          undefined,
          'expired'
        )
      }
      await this.applyGraphStatus(plan, 'relay', 'failed', undefined, 'expired')
      return {
        action: 'stop',
        plan: await this.updatePlan(plan, {
          phase: 'failed',
          resumePhase: undefined,
          errorStatus: 'INTENT_DEADLINE_EXPIRED'
        })
      }
    }
    const viewer = storedSpendViewer(plan)
    const signed: Array<{
      readonly sequence: number
      readonly quote: ConfidentialQuote
      readonly order: NonNullable<ConfidentialQuote['oneClickOrder']>
      readonly binding: { readonly deadline: number }
      readonly signedPayload: NonNullable<ConfidentialWithdrawRow['signedPayload']>
    }> = []
    for (const row of targets) {
      const quote = await this.quotes.quoteBound(this.quotes.directSpendQuoteInput(plan, viewer))
      const order = quote.oneClickOrder
      if (!order || !confidentialOwnerOrderMatches(quote, viewer)) {
        await this.scheduleMonitoring()
        return { action: 'wait' }
      }
      this.quotes.assertQuoteBinding(
        quote,
        {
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
          slippageBps: plan.slippageBps
        },
        this.now()
      )
      if (!(await directSpendFeesMatch(plan, quote))) {
        await this.applyGraphStatus(plan, `withdraw:${row.sequence}`, 'failed')
        await this.applyGraphStatus(plan, 'relay', 'failed')
        return {
          action: 'stop',
          plan: await this.updatePlan(plan, {
            phase: 'failed',
            resumePhase: undefined,
            errorStatus: 'QUOTE_CHANGED'
          })
        }
      }
      if (
        BigInt(quote.quote.amountOut) < BigInt(plan.minimumOutputRaw) ||
        BigInt(quote.quote.minAmountOut) < BigInt(plan.minimumOutputRaw)
      ) {
        await this.scheduleMonitoring()
        return { action: 'wait' }
      }
      const identity = await this.requirePlanIdentity(plan)
      if (!interactive && requiresSigningInteraction(identity.context.keyDomainSource)) {
        return {
          action: 'stop',
          plan: await this.updatePlan(plan, { phase: 'needs-auth', resumePhase: 'submitting' })
        }
      }
      const signingChainId = this.directSpendSigningChainId(plan, identity)
      const generated = await this.options.api.generateIntent({
        signerId: plan.signerId,
        depositAddress: quote.quote.depositAddress,
        standard: confidentialIntentStandard(signingChainId)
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
      const signedPayload = await this.options.signer.signMessage({
        identity,
        chainId: signingChainId,
        payload: binding.payload,
        expiresAt: binding.deadline
      })
      signed.push({ sequence: row.sequence, quote, order, binding, signedPayload })
    }
    const rows = plan.withdraws.map(row => {
      const replacement = signed.find(item => item.sequence === row.sequence)
      if (!replacement) return row
      return Object.freeze({
        ...row,
        amountRaw: replacement.quote.quote.amountOut,
        depositAddress: replacement.quote.quote.depositAddress,
        oneClickOrder: replacement.order,
        deadline: replacement.binding.deadline,
        status: 'SIGNED' as const,
        signedPayload: replacement.signedPayload
      })
    })
    const frozenRequest = normalizeConfidentialWithdrawRequest({
      from_amount: plan.source.amountRaw,
      from_chain: plan.source.chainName,
      from_token: plan.source.protocolAssetId,
      mode: plan.source.protocolAssetId === plan.destination.protocolAssetId ? 'TRANSFER' : 'SWAP',
      signer_id: plan.signerId,
      withdraws: Object.freeze(
        rows.map(row =>
          Object.freeze({
            amount: row.amountRaw,
            deposit_address: row.depositAddress,
            destination_address: plan.destination.address,
            destination_chain: plan.destination.chainName,
            execution_type: 'CONFIDENTIAL_1CLICK' as const,
            sequence: row.sequence,
            signed_payload: row.signedPayload!,
            token: plan.destination.protocolAssetId
          })
        )
      )
    })
    const requestFingerprint = await fingerprintConfidentialValue(frozenRequest)
    const updated = await this.updatePlan(plan, {
      withdraws: Object.freeze(rows),
      frozenRequest,
      requestFingerprint
    })
    for (const row of rows) {
      if (!signed.some(item => item.sequence === row.sequence)) continue
      await this.applyGraphStatus(updated, `withdraw:${row.sequence}`, 'confirming', {
        externalReference: row.depositAddress
      })
    }
    return { action: 'retry', plan: updated }
  }

  private async recoverOrSubmit(
    plan: ConfidentialFundingPlan,
    accessToken: string
  ): Promise<ConfidentialFundingPlan> {
    const frozenRequest = await validatedFrozenRequest(plan)
    const recovered = await this.recoverMissingOwnerOrder(plan)
    if (recovered.action === 'wait') return plan
    if (recovered.action === 'stop') return recovered.plan
    if (recovered.action === 'retry') return this.recoverOrSubmit(recovered.plan, accessToken)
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
          const stillUnfunded =
            (prior === 'PENDING_DEPOSIT' || prior === 'INCOMPLETE_DEPOSIT') &&
            row.intentHash === undefined &&
            row.transactionHash === undefined &&
            !priorStatus.transactionHash &&
            !/[1-9]/.test(priorStatus.depositedAmountRaw ?? '') &&
            !/[1-9]/.test(priorStatus.settledAmountOutRaw ?? '')
          if (
            current.operation === 'withdraw' &&
            current.sourceDomain === 'shield' &&
            !current.requiresDeposit &&
            !needsConfidentialSubmissionCheck(current) &&
            stillUnfunded
          ) {
            await this.applyGraphStatus(
              current,
              `withdraw:${row.sequence}`,
              'failed',
              undefined,
              'expired'
            )
            await this.applyGraphStatus(current, 'relay', 'failed', undefined, 'expired')
            return this.updatePlan(current, {
              phase: 'failed',
              resumePhase: undefined,
              errorStatus: 'INTENT_DEADLINE_EXPIRED'
            })
          }
          if (!needsConfidentialSubmissionCheck(current)) await this.scheduleMonitoring()
          return current
        }
        if (needsConfidentialSubmissionCheck(current)) await this.requirePlanIdentity(current)
        if (
          current.purpose === 'native-zec-swap' &&
          hasTransparentIncludingUnifiedEncoding(current.destination.address, current.network)
        )
          await this.assertOwnZcashFundingRecipient(current)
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
    if (
      !processing.requiresDeposit &&
      (processing.operation === 'withdraw' || processing.operation === 'swap')
    ) {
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
    const chainId = this.orderHistoryAuthChain(plan, identity)
    if (!interactive && requiresSigningInteraction(identity.context.keyDomainSource)) {
      throw new Error('Confidential order history authorization is required')
    }
    const challenge = await this.options.api.createOrderAuthChallenge({
      walletAddress: identity.address,
      chainId: parseChainId(chainId).reference
    })
    const signed = await this.options.signer.signMessage({
      identity,
      chainId,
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
      if (match && !matchesClusterOrder(plan, match))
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
        matches.push(...details.filter(order => matchesClusterOrder(plan, order)))
      }
      if (!result.hasNextPage) break
    }
    if (matches.length > 1) throw new Error('Multiple Cluster orders match the signed batch')
    return matches[0] ?? null
  }

  private async recoverOrSubmitCluster(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialFundingPlan> {
    const invalidBatch = 'Frozen Cluster batch was modified or is unavailable'
    await validatedFrozenRequest(plan, invalidBatch, invalidBatch)
    const signerFamily = this.confidentialPlanSignerFamily(plan)
    if (signerFamily !== 'evm') {
      if (plan.batchSubmissionAttemptedAt === undefined) {
        if (plan.withdraws.some(row => row.deadline <= this.now())) {
          throw new Error(
            'Cluster signatures expired before submission. Review the transfer again.'
          )
        }
        plan = await this.updatePlan(plan, { batchSubmissionAttemptedAt: this.now() })
        try {
          const result = await this.options.api.submitWithdraws(plan.frozenRequest!, signerFamily)
          plan = await this.updatePlan(plan, { orderId: result.orderId, phase: 'processing' })
        } catch (error) {
          if (isExplicitAppFeeRejection(error)) {
            plan = await this.updatePlan(plan, { errorStatus: 'APP_FEE_REJECTED_2002' })
            return this.finishRejectedCluster(plan)
          }
          await this.scheduleMonitoring()
          return plan
        }
      }
      // An attempted NEAR batch is recovered from deposit-address status, not resubmitted.
      if (plan.phase === 'submitting') {
        plan = await this.updatePlan(plan, { phase: 'processing' })
      }
      await this.scheduleMonitoring()
      return plan
    }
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

  private async repairPrematureShieldDepositFailure(
    plan: ConfidentialFundingPlan,
    status: ConfidentialStatus
  ): Promise<ConfidentialFundingPlan> {
    if (plan.operation !== 'deposit' || (plan.phase !== 'failed' && plan.phase !== 'expired')) {
      return plan
    }
    const scope = {
      keyDomainId: parseKeyDomainId(plan.keyDomainId),
      accountId: parseAccountId(plan.accountId)
    }
    const transactionId = parseTransactionId(plan.transactionId)
    const readGraph = () => this.options.repository.get(scope, transactionId)
    const graph = await readGraph()
    const origin = graph?.segments.find(segment => segment.role === 'origin')
    const relay = graph?.segments.find(segment => segment.role === 'relay')
    if (!origin || !relay) return plan
    if (origin.status === 'failed' || origin.failure?.code === 'reverted') return plan
    if (
      relay.status !== 'final' &&
      relay.failure?.code !== 'expired' &&
      relay.failure?.code !== 'relay-failed'
    ) {
      return plan
    }
    const nearHash = origin.evidence?.transactionHash ?? plan.preparedDeposit?.transactionHash
    if (
      parseChainId(plan.source.chainId).namespace === 'near' &&
      nearHash &&
      origin.status !== 'final'
    ) {
      if ((await this.observeNearDeposit(plan, nearHash)) === 'failed') return plan
    }
    const observed = await readGraph()
    const observedOrigin = observed?.segments.find(segment => segment.role === 'origin')
    if (
      !observedOrigin ||
      observedOrigin.status === 'failed' ||
      observedOrigin.failure?.code === 'reverted' ||
      !(await this.shieldDepositSourceIsFinal(plan))
    ) {
      return plan
    }
    if (
      !shieldDepositHasArrived({
        protocolStatus: status.status,
        settledAmountOutRaw: status.settledAmountOutRaw,
        minimumOutputRaw: plan.minimumOutputRaw
      })
    ) {
      return plan
    }
    const session = await this.readUsableSessionForPlan(plan).catch(() => null)
    const balances = session
      ? await this.readAndCacheBalancesForPlan(plan, session.accessToken).catch(() => null)
      : null
    if (balances === null) return plan
    const relayNow = observed?.segments.find(segment => segment.role === 'relay')
    if (!relayNow) return plan
    if (relayNow.status !== 'final') {
      if (relayNow.failure?.code !== 'expired' && relayNow.failure?.code !== 'relay-failed') {
        return plan
      }
      await this.applyGraphStatus(plan, 'relay', 'final')
    }
    const repaired = await readGraph()
    if (repaired?.segments.find(segment => segment.role === 'relay')?.status !== 'final') {
      return plan
    }
    const settledOutputRaw = status.settledAmountOutRaw
    if (!settledOutputRaw) return plan
    const ready = await this.updatePlan(plan, {
      phase: 'ready',
      settledOutputRaw,
      errorStatus: undefined,
      resumePhase: undefined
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
          } else {
            plan = await this.repairPrematureShieldDepositFailure(plan, status)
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
    if (!matchesClusterOrder(plan, order))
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
    // Wallet history challenges accept only an EVM address. NEAR settlement uses order-status.
    const observesClusterHistory =
      plan.operation === 'cluster' &&
      Boolean(plan.orderId) &&
      this.confidentialPlanSignerFamily(plan) === 'evm'
    if (observesClusterHistory && plan.orderId) {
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
        await this.options.store.deleteSession(
          plan.network,
          plan.keyDomainId,
          plan.accountId,
          plan.signerId
        )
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
      identity.context.chainAccount.scope.accountId,
      identity.address
    )
  }

  private async readUsableSessionForPlan(plan: ConfidentialFundingPlan) {
    return this.readUsableSessionForScope(plan.keyDomainId, plan.accountId, plan.signerId)
  }

  private async readUsableSessionForScope(
    keyDomainId: string,
    accountId: string,
    signerId?: string
  ) {
    const session = await this.options.store.getSession(
      this.options.network,
      keyDomainId,
      accountId,
      signerId
    )
    if (!session) return null
    if (session.expiresAt > this.now() + SESSION_REFRESH_BUFFER_MS) return session
    if (session.refreshExpiresAt <= this.now()) return null
    try {
      const refreshed = await this.options.api.refresh(session)
      const retainedSignerId =
        session.signerId ??
        (signerId && isConfidentialEvmSigner(signerId) ? signerId.toLowerCase() : undefined)
      const next = Object.freeze(
        retainedSignerId ? { ...refreshed, signerId: retainedSignerId } : refreshed
      )
      await this.options.store.putSession(this.options.network, keyDomainId, accountId, next)
      return next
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
        assertUnreservedBalance(
          plans,
          this.now(),
          plan.source.protocolAssetId,
          plan.source.amountRaw,
          available,
          plan.planId,
          plan.signerId
        )
      } else if (BigInt(available) < BigInt(plan.source.amountRaw)) {
        throw new Error('Confidential balance changed. Review the transfer again.')
      }
      return this.updatePlan(plan, { confidentialBaselineRaw: available })
    }
    return this.updatePlan(plan, { confidentialBaselineRaw: available })
  }

  private nearShieldChainId(): ChainId {
    return parseChainId(getNearNetworkConfig(this.options.network).chainId).id
  }

  private async resolveDepositExecutionIdentity(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialSigningIdentity> {
    const source = parseChainId(plan.source.chainId)
    if (source.namespace !== 'near' && source.namespace !== 'eip155') {
      return this.requirePlanIdentity(plan)
    }
    const identity = await this.options.signer.resolveIdentity(source.id)
    if (
      identity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== plan.accountId
    ) {
      throw new Error('Active Wallet Account changed before private funding completed')
    }
    return identity
  }

  private async resolveShieldAccountIdentity(): Promise<ConfidentialSigningIdentity> {
    const nearChainId = this.nearShieldChainId()
    const loginKind = await this.options.signer.nearShieldLoginKind(nearChainId)
    if (loginKind === 'near') {
      return this.options.signer.resolveIdentity(nearChainId)
    }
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

  private async resolveDirectFundingIdentities(input: {
    readonly operation?: string
    readonly sourceDomain?: string
    readonly destinationDomain?: string
    readonly source: { readonly chainId: string }
    readonly destination: { readonly chainId: string }
  }): Promise<{
    readonly sourceIdentity: ConfidentialSigningIdentity
    readonly destinationIdentity: ConfidentialSigningIdentity
    readonly sourceSigningChain: ChainId
  }> {
    if (spendsShieldBalance(input)) {
      const identity = await this.resolveShieldAccountIdentity()
      return {
        sourceIdentity: identity,
        destinationIdentity: identity,
        sourceSigningChain: parseChainId(identity.context.chainAccount.scope.chainId).id
      }
    }
    const destinationSigningChain = await this.resolveFundingSigningChain(input)
    const sourceSigningChain =
      input.source.chainId.startsWith('eip155:') || input.source.chainId.startsWith('near:')
        ? parseChainId(input.source.chainId).id
        : destinationSigningChain
    const sourceIdentity = await this.options.signer.resolveIdentity(sourceSigningChain)
    const destinationIdentity = await this.options.signer.resolveIdentity(destinationSigningChain)
    return { sourceIdentity, destinationIdentity, sourceSigningChain }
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
    if (input.source.chainId.startsWith('near:') || input.destination.chainId.startsWith('near:')) {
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

  private async assertCurrentHardwareAccount(identity: ConfidentialSigningIdentity): Promise<void> {
    const current = await this.options.signer.resolveIdentity(
      identity.context.chainAccount.scope.chainId
    )
    this.assertSameAccount(identity, current)
    if (identity.context.generationId !== current.context.generationId) {
      throw new Error('Active Wallet Account changed during Shield authorization')
    }
  }

  private async authenticateSession(
    identity: ConfidentialSigningIdentity,
    expiresAt?: number,
    hardwareReview?: ConfidentialHardwareMessageReview
  ) {
    const unsigned = await this.options.api.createAuthPayload(
      identity.address,
      confidentialSignerFamily(identity.context.chainAccount.scope.chainId)
    )
    const sessionReview =
      hardwareReview ??
      (identity.kind === 'near' && requiresSigningInteraction(identity.context.keyDomainSource)
        ? {
            purpose: 'confidential-session' as const,
            validate: () => this.assertCurrentHardwareAccount(identity)
          }
        : undefined)
    const signed = await this.options.signer.signMessage({
      identity,
      chainId: identity.context.chainAccount.scope.chainId,
      payload: unsigned.payload,
      expiresAt:
        unsigned.expiresAt === undefined
          ? expiresAt
          : Math.min(unsigned.expiresAt, expiresAt ?? Infinity),
      hardwareReview: sessionReview
    })
    const authenticated = await this.options.api.authenticate(signed)
    const scope = identity.context.chainAccount.scope
    if (requiresSigningInteraction(identity.context.keyDomainSource)) {
      await this.assertCurrentHardwareAccount(identity)
    }
    await this.options.store.putSession(
      this.options.network,
      scope.keyDomainId,
      scope.accountId,
      Object.freeze({ ...authenticated, signerId: identity.address })
    )
    return Object.freeze({ ...authenticated, signerId: identity.address })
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
      requestedAt,
      identity.address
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
      requestedAt,
      plan.signerId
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

  private nearPreparedDeposit(plan: ConfidentialFundingPlan) {
    const transfer = plan.preparedDeposit?.preparedTransfer
    if (!isNearConfidentialDeposit(transfer)) return null
    try {
      return parsePreparedNearConfidentialDeposit(transfer)
    } catch {
      return null
    }
  }

  private isNearShieldDepositObservingPhase(plan: ConfidentialFundingPlan): boolean {
    return (
      plan.phase === 'deposit-signed' ||
      plan.phase === 'deposit-confirming' ||
      (plan.phase === 'needs-auth' &&
        (plan.resumePhase === 'deposit-signed' || plan.resumePhase === 'deposit-confirming'))
    )
  }

  private isOpenNearShieldDeposit(plan: ConfidentialFundingPlan): boolean {
    if (
      !plan.requiresDeposit ||
      parseChainId(plan.source.chainId).namespace !== 'near' ||
      plan.phase === 'ready' ||
      plan.phase === 'failed' ||
      plan.phase === 'cancelled' ||
      plan.phase === 'expired' ||
      plan.phase === 'refunded'
    ) {
      return false
    }
    if (plan.operation === 'deposit') return true
    return plan.operation === 'cluster' && this.isNearShieldDepositObservingPhase(plan)
  }

  private nearHardwareDepositViewer(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): OneClickViewer | null {
    if (!this.isOpenNearShieldDeposit(plan)) return null
    if (identity.kind !== 'near' || !requiresSigningInteraction(identity.context.keyDomainSource))
      return null
    if (
      identity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== plan.accountId ||
      identity.addressIndex !== plan.addressIndex
    ) {
      return null
    }
    const quote = plan.depositQuote
    const order = quote?.oneClickOrder
    const viewer = order?.viewer
    if (
      !quote ||
      !order ||
      !viewer ||
      viewer.chainFamily !== 'near' ||
      order.depositAddress !== quote.quote.depositAddress ||
      (order.depositMemo !== undefined && order.depositMemo !== quote.quote.depositMemo) ||
      (viewer.walletAddress !== identity.address && viewer.walletAddress !== identity.peaAddress) ||
      plan.source.address !== viewer.walletAddress
    ) {
      return null
    }
    return viewer
  }

  private authorizeOrderOwner(
    ...args: Parameters<typeof authorizeOneClickOrderOwner>
  ): ReturnType<typeof authorizeOneClickOrderOwner> {
    const authorize = this.options.authorizeOneClickOrderOwner ?? authorizeOneClickOrderOwner
    return authorize(...args)
  }

  private async authorizeNearHardwareDepositStatus(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): Promise<void> {
    const viewer = this.nearHardwareDepositViewer(plan, identity)
    if (!viewer) return
    const chainId = parseChainId(plan.source.chainId).id
    await this.authorizeOrderOwner(
      {
        network: plan.network,
        walletId: plan.keyDomainId,
        accountId: plan.accountId,
        viewer
      },
      async challenge => {
        if (!challenge.near) throw new Error('Confidential order status challenge is invalid')
        return this.options.signer.signNearOrderStatus({
          identity,
          chainId,
          accountId: viewer.walletAddress,
          message: challenge.message,
          recipient: challenge.near.recipient,
          nonce: challenge.near.nonce,
          expiresAt: challenge.expiresAt
        })
      }
    )
  }

  private async broadcastNearDeposit(
    plan: ConfidentialFundingPlan
  ): Promise<ConfidentialFundingPlan> {
    const bridge = this.options.nearDeposit
    const rawTransaction = plan.preparedDeposit?.rawTransaction
    const expectedHash = plan.preparedDeposit?.transactionHash
    if (!bridge || !rawTransaction || !expectedHash) {
      await this.scheduleMonitoring()
      return plan
    }
    let transactionHash: string
    try {
      transactionHash = await bridge.broadcastSignedTransaction(rawTransaction)
    } catch {
      await this.scheduleMonitoring()
      return plan
    }
    if (transactionHash !== expectedHash) {
      await this.scheduleMonitoring()
      return plan
    }
    const confirming = await this.updatePlan(plan, { phase: 'deposit-confirming' })
    await this.applyGraphStatus(confirming, 'origin', 'broadcast', { transactionHash })
    return confirming
  }

  private async observeNearDeposit(
    plan: ConfidentialFundingPlan,
    transactionHash: string
  ): Promise<'failed' | 'final' | 'pending'> {
    const bridge = this.options.nearDeposit
    const signerId = this.nearPreparedDeposit(plan)?.signerId
    if (!bridge || !signerId) return 'pending'
    const status = await bridge
      .getTransactionStatus(transactionHash, signerId)
      .catch(() => ({ status: 'unknown' as const }))
    if (status.status === 'final') {
      await this.applyGraphStatus(plan, 'origin', 'final', { transactionHash })
      return 'final'
    }
    if (status.status === 'failed') {
      await this.applyGraphStatus(plan, 'origin', 'failed', undefined, 'reverted')
      return 'failed'
    }
    return 'pending'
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
    const nearDeposit =
      this.nearPreparedDeposit(plan) !== null ||
      parseChainId(plan.source.chainId).namespace === 'near'
    if (existing && !isGasStationFundingActivityGraph(existing)) {
      if (nearDeposit) return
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
    const nearPrepared = nearDeposit ? this.nearPreparedDeposit(plan) : null
    const prepared =
      nearDeposit || !plan.preparedDeposit
        ? null
        : parsePreparedEvmTransfer(plan.preparedDeposit.preparedTransfer)
    const feeAsset = nearPrepared
      ? this.options.assets
          .list(parseChainId('near:mainnet').id)
          .find(entry => entry.asset.kind === 'native')?.asset.id
      : prepared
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
        ...(nearPrepared ? { senderAddress: nearPrepared.signerId } : {}),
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
        ...(feeAsset && nearPrepared
          ? {
              feeAssetId: feeAsset,
              maximumFeeRaw: nearPrepared.maximumFeeYocto,
              networkFeeRaw: nearPrepared.expectedFeeYocto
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
      if (!current || current.status === 'final') return
      const correctRelay = segment === 'relay' && current.status === 'failed' && status === 'final'
      if (current.status === 'failed' && !correctRelay) return
      const now = this.now()
      const event = {
        id: parseTransactionEventId(`event:confidential:${crypto.randomUUID()}`),
        status,
        cause: correctRelay
          ? ('correction' as const)
          : status === 'failed'
            ? ('failure' as const)
            : ('progress' as const),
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
      !order ||
      order.depositAddress !== depositAddress ||
      (stage === 'deposit' && order.depositMemo !== plan.depositQuote?.quote.depositMemo)
    )
      return null
    try {
      const optionalNearProof =
        stage === 'deposit' &&
        plan.operation === 'deposit' &&
        plan.source.chainId.startsWith('near:') &&
        order.viewer?.chainFamily === 'near' &&
        order.viewer.walletAddress === plan.source.address &&
        Boolean(plan.preparedDeposit?.transactionHash)
      const status = await this.externalOrders.readOwnerStatus(
        plan,
        order,
        needsOneClickOwnerStatus(plan) &&
          !optionalNearProof &&
          plan.phase !== 'needs-auth' &&
          !isTerminalPhase(plan.phase)
      )
      if (this.shouldReadSavedEvmShieldDeposit(plan, stage, order, status)) {
        return await this.readSavedEvmShieldDeposit(plan, order, status)
      }
      return status
    } catch (error) {
      if (error instanceof OneClickAuthorizationRequired) {
        const identity = await this.requirePlanIdentity(plan).catch(() => null)
        if (requiresSigningInteraction(identity?.context.keyDomainSource)) throw error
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

  private shouldReadSavedEvmShieldDeposit(
    plan: ConfidentialFundingPlan,
    stage: 'deposit' | 'before-submit' | 'submit-recovery' | 'settlement',
    order: OneClickOrder,
    status: ConfidentialStatus | null
  ): status is ConfidentialStatus {
    return (
      stage === 'deposit' &&
      plan.operation === 'deposit' &&
      order.viewer?.chainFamily === 'near' &&
      status?.code === 'unsupported_wallet_type' &&
      isConfidentialEvmSigner(plan.signerId)
    )
  }

  private async readSavedEvmShieldDeposit(
    plan: ConfidentialFundingPlan,
    order: OneClickOrder,
    nearStatus: ConfidentialStatus
  ): Promise<ConfidentialStatus | null> {
    logShieldDepositStatusCategory(plan, 'evm-principal')
    const evmStatus = await this.externalOrders
      .readOwnerStatus(plan, {
        depositAddress: order.depositAddress,
        ...(order.depositMemo === undefined ? {} : { depositMemo: order.depositMemo }),
        viewer: {
          chainFamily: 'evm',
          walletAddress: plan.signerId.toLowerCase(),
          signingMode: 'public'
        }
      })
      .catch(() => {
        logShieldDepositStatusCategory(plan, 'evm-principal-unavailable')
        return null
      })
    if (evmStatus && evmStatus.code !== 'unsupported_wallet_type') return evmStatus
    return this.readArrivedShieldOrderStatus(plan, order.depositAddress, nearStatus)
  }

  private async readArrivedShieldOrderStatus(
    plan: ConfidentialFundingPlan,
    depositAddress: string,
    fallback: ConfidentialStatus
  ): Promise<ConfidentialStatus> {
    logShieldDepositStatusCategory(plan, 'order-status')
    try {
      const status = await this.options.api.getStatus(depositAddress, plan.source.chainId)
      if (
        shieldDepositHasArrived({
          protocolStatus: status.status,
          settledAmountOutRaw: status.settledAmountOutRaw,
          minimumOutputRaw: plan.minimumOutputRaw
        })
      ) {
        return status
      }
      logShieldDepositStatusCategory(plan, 'order-status-pending')
    } catch {
      logShieldDepositStatusCategory(plan, 'order-status-unavailable')
    }
    return fallback
  }

  private isNearIncognitoCluster(value: {
    readonly source: { readonly chainId: string }
    readonly destination: { readonly chainId: string }
  }): boolean {
    return (
      parseChainId(value.source.chainId).namespace === 'near' &&
      value.source.chainId === value.destination.chainId
    )
  }

  private isNearDirectShieldWithdraw(value: {
    readonly operation?: string
    readonly sourceDomain?: string
    readonly source: { readonly chainId: string }
    readonly destination: { readonly chainId: string }
  }): boolean {
    return (
      value.operation === 'withdraw' &&
      value.sourceDomain === 'shield' &&
      this.isNearIncognitoCluster(value)
    )
  }

  private async nearDirectShieldPrincipal(
    sourceIdentity: ConfidentialSigningIdentity,
    input: {
      readonly operation?: string
      readonly sourceDomain?: string
      readonly source: { readonly chainId: string }
      readonly destination: { readonly chainId: string }
      readonly externalRecipient?: string
    }
  ): Promise<ConfidentialSigningIdentity | null> {
    if (!this.isNearDirectShieldWithdraw(input)) return null
    // An external NEAR recipient does not need this wallet's own NEAR account.
    if (input.externalRecipient) return this.resolveShieldAccountIdentity()
    return this.nearClusterPrincipal(sourceIdentity, await this.requireNearAccount(sourceIdentity))
  }

  private async nearClusterPrincipal(
    execution: ConfidentialSigningIdentity,
    account: NearConfidentialAccount
  ): Promise<ConfidentialSigningIdentity> {
    const kind = account.walletSource
      ? resolveConfidentialIdentity({
          walletSource: account.walletSource,
          accountIndex: account.accountIndex
        }).kind
      : 'unavailable'
    if (kind !== 'evm') return execution
    const evmChainId = parseChainId(getEvmNetworkConfig(this.options.network).chainId).id
    const evmIdentity = await this.options.signer.resolveIdentity(evmChainId)
    if (
      evmIdentity.kind !== 'evm' ||
      !isConfidentialEvmSigner(evmIdentity.address) ||
      evmIdentity.address !== evmIdentity.address.toLowerCase() ||
      evmIdentity.context.chainAccount.scope.keyDomainId !==
        execution.context.chainAccount.scope.keyDomainId ||
      evmIdentity.context.chainAccount.scope.accountId !==
        execution.context.chainAccount.scope.accountId ||
      evmIdentity.addressIndex !== execution.addressIndex
    ) {
      throw new Error('Confidential funding account or network changed')
    }
    return evmIdentity
  }

  private confidentialPlanSignerFamily(
    plan: Pick<
      ConfidentialFundingPlan,
      'operation' | 'signerId' | 'source' | 'destination' | 'network'
    >
  ): 'evm' | 'near' {
    if (plan.operation === 'cluster' || plan.operation === 'deposit') {
      return isConfidentialEvmSigner(plan.signerId) ? 'evm' : 'near'
    }
    return confidentialSignerFamily(
      confidentialSigningChainId(plan.source.chainId, plan.destination.chainId, plan.network)
    )
  }

  /**
   * History challenges accept only an EVM chain id. An EVM-principal NEAR
   * cluster still proves that principal, on the chain that resolved it.
   */
  private orderHistoryAuthChain(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): ChainId {
    const source = parseChainId(plan.source.chainId)
    if (source.namespace === 'eip155') return source.id
    const principal = parseChainId(identity.context.chainAccount.scope.chainId)
    if (principal.namespace !== 'eip155') {
      throw new Error('Wallet history identity is invalid')
    }
    return principal.id
  }

  private clusterIntentChain(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): ChainId {
    if (
      plan.operation === 'cluster' &&
      identity.kind === 'evm' &&
      parseChainId(plan.source.chainId).namespace === 'near'
    ) {
      return parseChainId(identity.context.chainAccount.scope.chainId).id
    }
    return confidentialSigningChainId(plan.source.chainId, plan.destination.chainId, plan.network)
  }

  private async nearClusterRouteChanged(
    plan: ConfidentialFundingPlan,
    identity: ConfidentialSigningIdentity
  ): Promise<boolean> {
    const account = await this.requireNearAccount(identity)
    const sourceAddress =
      plan.sourceDomain === 'private' ? account.peaAccountId : account.mainAccountId
    const destinationAddress =
      plan.destinationDomain === 'private' ? account.peaAccountId : account.mainAccountId
    return plan.source.address !== sourceAddress || plan.destination.address !== destinationAddress
  }

  private async requirePlanIdentity(plan: ConfidentialFundingPlan) {
    const creditsShieldPrincipal = spendsShieldBalance(plan) || plan.requiresDeposit
    let identity = creditsShieldPrincipal
      ? await this.resolveShieldAccountIdentity()
      : await this.options.signer.resolveIdentity(
          confidentialSigningChainId(plan.source.chainId, plan.destination.chainId, plan.network)
        )
    let nearExecution = identity
    const nearCluster = plan.operation === 'cluster' && this.isNearIncognitoCluster(plan)
    const nearDirectDeposit =
      plan.operation === 'deposit' && parseChainId(plan.source.chainId).namespace === 'near'
    const nearShieldWithdraw = this.isNearDirectShieldWithdraw(plan)
    const externalNearShieldSend = nearShieldWithdraw && Boolean(plan.externalRecipient)
    let nearDepositAccount: NearConfidentialAccount | null = null
    if (nearDirectDeposit) {
      nearDepositAccount = await this.requireNearAccount(
        await this.resolveDepositExecutionIdentity(plan)
      )
    }
    if (
      (nearCluster || (nearShieldWithdraw && !externalNearShieldSend)) &&
      isConfidentialEvmSigner(plan.signerId)
    ) {
      const account = await this.requireNearAccount(identity)
      const principal = await this.nearClusterPrincipal(identity, account)
      if (principal.address !== plan.signerId) {
        throw new Error('Active Wallet Account changed before private funding completed')
      }
      identity = principal
    }
    if (nearShieldWithdraw && !externalNearShieldSend && isConfidentialEvmSigner(plan.signerId)) {
      nearExecution = await this.options.signer.resolveIdentity(
        parseChainId(getNearNetworkConfig(plan.network).chainId).id
      )
    }
    // The withdrawal lands on the NEAR account. The EVM principal only signs the spend.
    // A private-funding deposit still checks the PEA on the EVM source identity.
    const routeIdentity =
      nearShieldWithdraw && isConfidentialEvmSigner(plan.signerId) && !externalNearShieldSend
        ? nearExecution
        : plan.operation === undefined && plan.requiresDeposit
          ? await this.options.signer.resolveIdentity(
              confidentialSigningChainId(
                plan.source.chainId,
                plan.destination.chainId,
                plan.network
              )
            )
          : identity
    if (
      !nearCluster &&
      plan.operation === 'withdraw' &&
      plan.sourceDomain === 'shield' &&
      !isConfidentialEvmSigner(plan.signerId) &&
      identity.address !== plan.signerId &&
      (plan.network === 'mainnet' || plan.network === 'testnet')
    ) {
      const nearIdentity = await this.options.signer
        .resolveIdentity(parseChainId(getNearNetworkConfig(plan.network).chainId).id)
        .catch(() => null)
      if (
        !nearIdentity ||
        nearIdentity.kind !== 'near' ||
        isConfidentialEvmSigner(nearIdentity.address) ||
        nearIdentity.address !== plan.signerId ||
        nearIdentity.addressIndex !== plan.addressIndex ||
        nearIdentity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
        nearIdentity.context.chainAccount.scope.accountId !== plan.accountId
      ) {
        throw new Error('Active Wallet Account changed before private funding completed')
      }
      identity = nearIdentity
    }
    await this.assertOwnZcashFundingRecipient(plan)
    const nearRouteChanged = nearCluster
      ? await this.nearClusterRouteChanged(plan, routeIdentity)
      : false
    const nearDepositSourceChanged = nearDepositAccount
      ? plan.source.address !==
        (plan.sourceDomain === 'private'
          ? nearDepositAccount.peaAccountId
          : nearDepositAccount.mainAccountId)
      : false
    const evmDepositSource =
      plan.operation === 'deposit' && parseChainId(plan.source.chainId).namespace === 'eip155'
        ? await this.resolveDepositExecutionIdentity(plan)
        : null
    // Cluster signerId is the Shield principal. Source and destination stay on
    // the chain account that sends the deposit and receives the withdrawal.
    const clusterRouteIdentity =
      plan.operation === 'cluster' && !nearCluster
        ? await this.resolveDepositExecutionIdentity(plan)
        : null
    if (
      identity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== plan.accountId ||
      identity.address !== plan.signerId ||
      identity.addressIndex !== plan.addressIndex ||
      routeIdentity.context.chainAccount.scope.keyDomainId !== plan.keyDomainId ||
      routeIdentity.context.chainAccount.scope.accountId !== plan.accountId ||
      (nearCluster
        ? nearRouteChanged
        : nearDepositAccount
          ? nearDepositSourceChanged
          : evmDepositSource
            ? plan.source.address.toLowerCase() !==
              (plan.sourceDomain === 'private'
                ? requireConfidentialPea(evmDepositSource)
                : evmDepositSource.address
              ).toLowerCase()
            : clusterRouteIdentity
              ? plan.source.address.toLowerCase() !==
                  (plan.sourceDomain === 'private'
                    ? requireConfidentialPea(clusterRouteIdentity)
                    : clusterRouteIdentity.address
                  ).toLowerCase() ||
                plan.destination.address.toLowerCase() !==
                  (plan.destinationDomain === 'private'
                    ? requireConfidentialPea(clusterRouteIdentity)
                    : clusterRouteIdentity.address
                  ).toLowerCase()
              : plan.operation === undefined
                ? requireConfidentialPea(routeIdentity).toLowerCase() !==
                  plan.destination.address.toLowerCase()
                : plan.operation === 'deposit'
                  ? plan.source.address.toLowerCase() !==
                    (plan.sourceDomain === 'private'
                      ? requireConfidentialPea(routeIdentity)
                      : routeIdentity.address
                    ).toLowerCase()
                  : plan.operation === 'swap'
                    ? plan.source.address.toLowerCase() !== routeIdentity.address.toLowerCase() ||
                      plan.destination.address.toLowerCase() !== routeIdentity.address.toLowerCase()
                    : plan.operation === 'confidential-transfer'
                      ? plan.source.address.toLowerCase() !== routeIdentity.address.toLowerCase() ||
                        !isAddress(plan.destination.address) ||
                        /^0x0{40}$/i.test(plan.destination.address) ||
                        (plan.destination.address.toLowerCase() ===
                          routeIdentity.address.toLowerCase() &&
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
                          plan.source.address.toLowerCase() !== routeIdentity.address.toLowerCase()
                        : plan.destination.address.toLowerCase() !==
                          (plan.destinationDomain === 'private'
                            ? requireConfidentialPea(routeIdentity)
                            : routeIdentity.address
                          ).toLowerCase())
    ) {
      throw new Error('Active Wallet Account changed before private funding completed')
    }
    return identity
  }

  private async assertOwnZcashFundingRecipient(value: {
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
  }): Promise<void> {
    if (value.purpose === undefined) return
    const sameAssetSwap = value.purpose === 'same-asset-zec-swap'
    const isMove = value.purpose === 'move' || sameAssetSwap
    const isNativeZecSwap = value.purpose === 'native-zec-swap'
    const active = await this.options.getNativeZecActiveAccount?.()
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
