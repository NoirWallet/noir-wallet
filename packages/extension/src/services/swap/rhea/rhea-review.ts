import { mapTransactionGraphToActivityItem, type ActivityItem } from '@/core/activity'
import type { SigningSummary } from '@/core/keyring/domain'
import type { TransactionProgressStep } from '@/core/swap/transaction-progress'
import type { Network } from '@/types'
import { resolveLedgerSigningNetworkPresentation } from '@/services/hardware/ledger-signing-network'
import { getNearSwapTransactionLabel } from './near-swap-transaction-label'
import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type { RheaSwapEvmCallView, RheaSwapReviewView } from '@/services/swap/rhea'
import {
  assessCombinedSwapFee,
  type CombinedSwapFeeLimit
} from '@/services/swap/rhea/combined-swap-review'
import type { NetworkFeeTier, RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { EvmFeeEstimate } from '@/infrastructure/chains/evm'
import type { EvmWalletClient } from '@/services/chains/evm/evm-wallet-client'
import { getChainAdapter } from '@/services/chains'
import {
  getRheaEvmQuoteOperations,
  matchesRheaQuoteSource
} from '@/services/chains/quote-transfers'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { ExecutionMode as QuoteDepositExecutionMode } from '@/core/accounts/execution-identity'
import {
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer
} from '@/services/swap/quote-deposit-transfer-client'
import { requiredRheaEvmApproval } from './rhea-evm-approval'
import { rheaSwapClient, type RheaExecutionReview } from '@/services/swap/rhea/rhea-swap-client'

export interface PendingRheaEvmAfterApproval {
  readonly approval: Readonly<{ token: string; spender: string; amountRaw: string }>
  readonly combined?: Readonly<{
    limit: CombinedSwapFeeLimit
    binding: RheaSwapTransactionBinding
    feeSelection: EvmFeeSelection
  }>
}

type MeasureStage = <Result>(stage: string, operation: () => Promise<Result>) => Promise<Result>
type FeeEdit = Readonly<{ approval: boolean; selection: EvmFeeSelection }>
type PreparedEvmReview = Extract<PreparedQuoteDepositTransfer, { family: 'evm' }>

interface RheaEvmReviewInput {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'evm' }>
  readonly execution: 'evm-transaction' | 'evm-signature'
  readonly binding: RheaSwapTransactionBinding
  readonly executionMode: QuoteDepositExecutionMode
  readonly capabilities: EvmExecutionCapabilities
  readonly allowCombinedApproval: boolean
  readonly feeTier: NetworkFeeTier
  readonly feeEdit: FeeEdit | undefined
  readonly customFee: FeeEdit | null
  readonly debugRequestId: string
  readonly isCurrent: () => boolean
  readonly measure: MeasureStage
  readonly measureRead: MeasureStage
}

export interface RheaEvmFeeEstimate {
  readonly maximumNetworkFee: string
  readonly feeEstimate: EvmFeeEstimate
  readonly feeSelection: EvmFeeSelection
  readonly afterApproval: PendingRheaEvmAfterApproval | null
}

type ReviewStop =
  | {
      kind: 'blocked'
      notice: string
      reason?: 'insufficient-funds' | 'approval-fee-unavailable'
    }
  | { kind: 'signature-required' }
  | { kind: 'cancelled' }

type RheaEvmReviewResult =
  | ReviewStop
  | {
      kind: 'prepared'
      transfer: PreparedEvmReview
      afterApproval: PendingRheaEvmAfterApproval | null
    }

type EstimateInput = RheaEvmReviewInput & { readonly stationPaysGas?: boolean }
type EstimateResult = ReviewStop | { kind: 'estimated'; estimate: RheaEvmFeeEstimate }
type ReviewedAction =
  | { kind: 'prepared'; transfer: PreparedEvmReview }
  | { kind: 'estimated'; feeEstimate: EvmFeeEstimate }

function approvalFeeFields(action: ReviewedAction) {
  if (action.kind === 'prepared') {
    const { summary } = action.transfer.review.review
    return summary.schema === 'evm.transaction.v1' ? summary.fields : null
  }
  const { maximumFeeWei, maxFeePerGasWei, gasPriceWei } = action.feeEstimate
  return { maximumFeeWei, maxFeePerGasWei, gasPriceWei: gasPriceWei ?? null }
}

type ReviewClients = {
  rhea: Pick<typeof rheaSwapClient, 'getEvmTransactionPlan' | 'getEvmSignaturePlan'>
  wallet: Pick<
    EvmWalletClient,
    | 'getTokenAllowance'
    | 'prepareContractCall'
    | 'prepareTransfer'
    | 'estimateTransferFee'
    | 'estimateContractCallFee'
  >
  reject: typeof quoteDepositTransferClient.reject
}

export function prepareRheaEvmReview(input: RheaEvmReviewInput, clients?: ReviewClients) {
  return reviewEvm('prepare', input, clients)
}

export function estimateRheaEvmReview(input: EstimateInput, clients?: ReviewClients) {
  return reviewEvm('estimate', input, clients)
}

function reviewEvm(
  mode: 'prepare',
  input: RheaEvmReviewInput,
  clients?: ReviewClients
): Promise<RheaEvmReviewResult>
function reviewEvm(
  mode: 'estimate',
  input: EstimateInput,
  clients?: ReviewClients
): Promise<EstimateResult>
async function reviewEvm(
  mode: 'prepare' | 'estimate',
  input: EstimateInput,
  clients?: ReviewClients
): Promise<RheaEvmReviewResult | EstimateResult> {
  const rhea = clients?.rhea ?? rheaSwapClient
  const { transaction: evm } = getChainAdapter('evm')
  const wallet = getRheaEvmQuoteOperations(clients?.wallet)
  const reject = clients?.reject ?? quoteDepositTransferClient.reject
  const { source, execution, binding, executionMode, debugRequestId, measure, measureRead } = input
  const { quoteHandle } = binding
  const chainId = source.chain.chain.id
  const { capabilities } = input
  if (execution === 'evm-signature' ? !capabilities.typedData : !capabilities.transaction) {
    return { kind: 'blocked', notice: 'This account cannot sign this route. Choose another route.' }
  }

  const plan =
    execution === 'evm-transaction'
      ? await measureRead('rhea-evm-plan', () => rhea.getEvmTransactionPlan(quoteHandle))
      : null
  const approval = plan
    ? plan.approval
    : (await measureRead('rhea-evm-signature-plan', () => rhea.getEvmSignaturePlan(quoteHandle)))
        .approval
  if (!input.isCurrent()) return { kind: 'cancelled' }
  const requiredApproval = await measureRead('evm-check-allowance', () =>
    requiredRheaEvmApproval({
      approval,
      chainId,
      owner: source.refundAddress,
      executionMode,
      getTokenAllowance: clients?.wallet.getTokenAllowance ?? evm.getTokenAllowance
    })
  )
  if (!input.isCurrent()) return { kind: 'cancelled' }

  const feeSelection = (forApproval: boolean): EvmFeeSelection => {
    if (input.feeEdit?.approval === forApproval) return input.feeEdit.selection
    if (input.customFee?.approval === forApproval) return input.customFee.selection
    return { kind: 'tier', tier: input.feeTier }
  }

  let transaction: RheaSwapEvmCallView
  let swapPlan = null
  if (requiredApproval) {
    if (!capabilities.approval) {
      return {
        kind: 'blocked',
        notice: 'This route requires a token approval that is unavailable.'
      }
    }
    swapPlan = input.allowCombinedApproval && capabilities.combinedApproval ? plan : null
    if (swapPlan?.transaction.value === '0') {
      swapPlan = await measureRead('evm-estimate-swap-gas-after-approval', () =>
        rhea.getEvmTransactionPlan(quoteHandle, { binding, executionMode })
      )
      if (!input.isCurrent()) return { kind: 'cancelled' }
    }
    transaction = requiredApproval.transaction
  } else {
    if (!plan) return { kind: 'signature-required' }
    transaction = plan.transaction
  }

  const nativeTransfer =
    !requiredApproval && source.asset.asset.kind === 'native' && transaction.data === '0x'
  const transferIntent = () => ({
    assetId: source.asset.asset.id,
    recipient: transaction.to,
    amountRaw: transaction.value
  })
  const callIntent = () => ({
    chainId,
    contractAddress: transaction.to,
    valueRaw: transaction.value,
    calldata: transaction.data
  })
  const estimate = () => {
    const options = {
      feeSelection: feeSelection(Boolean(requiredApproval)),
      executionMode,
      stationPaysGas: true
    }
    return nativeTransfer
      ? wallet.estimateFee(transferIntent(), options)
      : wallet.estimateContractCallFee(callIntent(), options)
  }
  const prepare = () => {
    if (requiredApproval) {
      return measure('evm-prepare-approval', () =>
        wallet.prepareContractCall(callIntent(), {
          feeSelection: feeSelection(true),
          executionMode,
          debugRequestId
        })
      )
    }
    const options = {
      rheaSwapBinding: binding,
      feeSelection: feeSelection(false),
      executionMode,
      debugRequestId
    }
    return nativeTransfer
      ? measure('evm-prepare-transfer', () => wallet.prepareRheaTransfer(transferIntent(), options))
      : measure('evm-prepare-contract-call', () =>
          wallet.prepareContractCall(callIntent(), options)
        )
  }

  const result: ReviewedAction =
    mode === 'prepare'
      ? {
          kind: 'prepared',
          transfer: Object.freeze({ family: 'evm' as const, source, review: await prepare() })
        }
      : {
          kind: 'estimated',
          feeEstimate: await measure(
            requiredApproval ? 'evm-estimate-approval' : 'evm-estimate-swap',
            estimate
          )
        }
  let afterApproval: PendingRheaEvmAfterApproval | null = null
  if (requiredApproval) {
    afterApproval = {
      approval: Object.freeze({
        token: requiredApproval.transaction.to,
        spender: requiredApproval.spender,
        amountRaw: requiredApproval.amountRaw
      })
    }
  }
  if (swapPlan && afterApproval) {
    const fields = approvalFeeFields(result)
    const fee =
      fields === null
        ? null
        : assessCombinedSwapFee(swapPlan, fields, source.networkFeeAsset.balance.availableRaw, true)
    if (!fee || fee.kind === 'blocked') {
      if (result.kind === 'prepared') await reject(result.transfer).catch(() => {})
      return {
        kind: 'blocked',
        reason: fee?.reason,
        notice:
          fee?.reason === 'insufficient-funds'
            ? `Insufficient ${source.networkFeeAsset.metadata.symbol} to cover this swap and its network fees.`
            : 'Could not prepare the token approval fee. Try again.'
      }
    }
    if (fee.kind === 'combined') {
      afterApproval = {
        ...afterApproval,
        combined: { limit: fee.limit, binding, feeSelection: feeSelection(false) }
      }
    }
  }
  if (result.kind === 'prepared') return { ...result, afterApproval }
  const { feeEstimate } = result
  const limit = afterApproval?.combined?.limit
  return {
    kind: 'estimated',
    estimate: {
      maximumNetworkFee: limit
        ? (limit.approvalFeeWei + limit.swapFeeWei).toString()
        : feeEstimate.maximumFeeWei,
      feeEstimate,
      feeSelection: feeSelection(Boolean(requiredApproval)),
      afterApproval
    }
  }
}

type WalletReviewInput = Omit<RheaEvmReviewInput, 'source' | 'execution'> & {
  readonly source: WalletOwnedQuoteAsset
  readonly review: RheaSwapReviewView
  readonly stationPaysGas?: boolean
}

export function prepareRheaBitcoinDeposit(input: {
  readonly source: Extract<WalletOwnedQuoteAsset, { family: 'bitcoin' }>
  readonly review: RheaSwapReviewView
  readonly binding: RheaSwapTransactionBinding
  readonly feeTier: NetworkFeeTier
  readonly executionMode?: QuoteDepositExecutionMode
}) {
  const { source, review, binding, feeTier, executionMode } = input
  const { kind, target, amountRaw } = review.execution
  if (kind !== 'bitcoin-transfer' || !target || amountRaw !== review.amountIn) {
    throw new Error('Bitcoin transaction amount differs from the quote. Get a new quote.')
  }
  return quoteDepositTransferClient.prepare({
    source,
    depositAddress: target,
    amountRaw: review.amountIn,
    rheaSwapBinding: binding,
    feeTier,
    executionMode
  })
}

export async function prepareWalletReview(input: WalletReviewInput): Promise<
  | Exclude<RheaEvmReviewResult, { kind: 'signature-required' | 'prepared' }>
  | {
      kind: 'prepared'
      transfer: PreparedQuoteDepositTransfer
      afterApproval: PendingRheaEvmAfterApproval | null
    }
  | { kind: 'signing'; signing: RheaExecutionReview }
> {
  const { source, review, binding, measure, executionMode, isCurrent } = input
  const { kind } = review.execution
  if (kind === 'bitcoin-transfer' && matchesRheaQuoteSource(source, kind)) {
    const transfer = await measure('bitcoin-prepare-deposit', () =>
      prepareRheaBitcoinDeposit({
        source,
        review,
        binding,
        feeTier: input.feeTier
      })
    )
    return { kind: 'prepared', transfer, afterApproval: null }
  }
  if (
    (kind === 'evm-transaction' || kind === 'evm-signature') &&
    matchesRheaQuoteSource(source, kind)
  ) {
    const reviewed = await prepareRheaEvmReview({ ...input, source, execution: kind })
    if (reviewed.kind !== 'signature-required') return reviewed
  } else if (!matchesRheaQuoteSource(source, kind)) {
    throw new Error('The source wallet does not support this swap route.')
  }
  if (!isCurrent()) return { kind: 'cancelled' }
  const signing = await measure('rhea-prepare-execution', () =>
    rheaSwapClient.prepareExecution(binding, executionMode, { stationPaysGas: true })
  )
  return { kind: 'signing', signing }
}

function rheaNearDrawerTitle(summary: SigningSummary): string {
  return summary.schema === 'near.transaction.v1'
    ? getNearSwapTransactionLabel(summary)
    : 'NEAR transaction'
}

export function getRheaSubmissionSteps(
  signing: RheaExecutionReview
): TransactionProgressStep[] | null {
  if (signing.kind !== 'batch') return null
  return signing.review.summaries.map((summary, index) => ({
    id: `near-swap-origin-${index}`,
    label: rheaNearDrawerTitle(summary),
    detail: 'NEAR',
    state: index === 0 ? 'active' : 'pending',
    statusLabel: index === 0 ? 'Submitting' : 'Pending'
  }))
}

export function getRheaLiveSubmissionSteps(
  signing: RheaExecutionReview,
  item: ActivityItem | undefined
): TransactionProgressStep[] | null {
  const initial = getRheaSubmissionSteps(signing)
  if (!initial || !item) return initial
  const origins = item.segments.filter(segment => segment.role === 'origin')
  const currentIndex = origins.findIndex(
    segment =>
      segment.status !== 'broadcast' &&
      segment.status !== 'confirming' &&
      segment.status !== 'final' &&
      segment.status !== 'failed'
  )
  return initial.map((step, index) => {
    const origin = origins[index]
    if (!origin) return step
    if (origin.status === 'final') {
      return { ...step, state: 'complete', statusLabel: 'Confirmed' }
    }
    if (origin.status === 'failed') {
      return { ...step, state: 'failed', statusLabel: 'Failed' }
    }
    if (origin.status === 'confirming') {
      return { ...step, state: 'active', statusLabel: 'Confirming' }
    }
    if (origin.status === 'broadcast') {
      return { ...step, state: 'active', statusLabel: 'Submitted' }
    }
    if (index === currentIndex) {
      return { ...step, state: 'active', statusLabel: 'Submitting' }
    }
    return { ...step, state: 'pending', statusLabel: 'Pending' }
  })
}

export function getRheaLedgerDrawerSteps(
  signing: RheaExecutionReview,
  network: {
    readonly networkMode: Network
    readonly chainEndpointSettings: unknown
  }
): readonly { readonly title: string; readonly network: string }[] | null {
  if (signing.kind !== 'batch' && signing.kind !== 'exchange') return null
  const networkName = resolveLedgerSigningNetworkPresentation(
    signing.review.chainId,
    network
  ).networkName
  return signing.review.summaries.map(summary => ({
    title: rheaNearDrawerTitle(summary),
    network: networkName
  }))
}

export async function confirmWalletReview({ kind, review }: RheaExecutionReview) {
  const result = await rheaSwapClient.confirmExecution(
    review.quoteHandle,
    review.payloadFingerprint
  )
  if ('exchangeId' in result) {
    return {
      sourceHash: result.sourceHash,
      originChain: 'near',
      transactionId: result.transactionId
    }
  }
  const origin = result.graph.segments.filter(segment => segment.role === 'origin').at(-1)
  return {
    sourceHash: origin?.evidence?.transactionHash,
    transactionId: result.graph.root.id,
    signedOrder: kind === 'message',
    initialActivity: kind === 'batch' ? mapTransactionGraphToActivityItem(result.graph) : undefined
  }
}
