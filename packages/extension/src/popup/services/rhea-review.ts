import { mapTransactionGraphToActivityItem, type ActivityItem } from '@/core/activity'
import type { EvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import type { RheaSwapEvmCallView, RheaSwapReviewView } from '@/core/services/rhea-swap'
import {
  assessCombinedSwapFee,
  type CombinedSwapFeeLimit
} from '@/core/services/rhea-swap/combined-swap-review'
import type { SigningSummary } from '@/core/keyring/domain'
import { getNearSwapTransactionLabel } from '@/core/services/rhea-swap/near-swap-transaction-label'
import type { Network } from '@/types'
import type { NetworkFeeTier, RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { EvmFeeEstimate, EvmFeeSelection } from '@/infrastructure/chains/evm'
import { evmWalletClient } from './evm-wallet-client'
import {
  quoteDepositTransferClient,
  type PreparedQuoteDepositTransfer,
  type QuoteDepositExecutionMode,
  type WalletOwnedQuoteAsset
} from './quote-deposit-transfer-client'
import { requiredRheaEvmApproval } from './rhea-evm-approval'
import { resolveLedgerSigningNetworkPresentation } from './ledger-signing-network'
import { rheaSwapClient, type RheaExecutionReview } from './rhea-swap-client'
import type { TransactionProgressStep } from './transaction-progress'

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

type RheaEvmReviewResult =
  | {
      kind: 'prepared'
      transfer: PreparedEvmReview
      afterApproval: PendingRheaEvmAfterApproval | null
    }
  | {
      kind: 'blocked'
      notice: string
      reason?: 'insufficient-funds' | 'approval-fee-unavailable'
    }
  | { kind: 'signature-required' }
  | { kind: 'cancelled' }

type ReviewClients = {
  rhea: Pick<typeof rheaSwapClient, 'getEvmTransactionPlan' | 'getEvmSignaturePlan'>
  wallet: Pick<
    typeof evmWalletClient,
    | 'getTokenAllowance'
    | 'prepareContractCall'
    | 'prepareTransfer'
    | 'estimateTransferFee'
    | 'estimateContractCallFee'
  >
  reject: typeof quoteDepositTransferClient.reject
}

export async function prepareRheaEvmReview(
  input: RheaEvmReviewInput,
  { rhea, wallet, reject }: ReviewClients = {
    rhea: rheaSwapClient,
    wallet: evmWalletClient,
    reject: quoteDepositTransferClient.reject
  }
): Promise<RheaEvmReviewResult> {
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
      getTokenAllowance: wallet.getTokenAllowance
    })
  )
  if (!input.isCurrent()) return { kind: 'cancelled' }

  const feeSelection = (forApproval: boolean): EvmFeeSelection => {
    if (input.feeEdit?.approval === forApproval) return input.feeEdit.selection
    if (input.customFee?.approval === forApproval) return input.customFee.selection
    return { kind: 'tier', tier: input.feeTier }
  }
  const callIntent = (call: RheaSwapEvmCallView) => ({
    chainId,
    contractAddress: call.to,
    valueRaw: call.value,
    calldata: call.data
  })
  const prepared = (review: PreparedEvmReview['review']): PreparedEvmReview =>
    Object.freeze({ family: 'evm', source, review })

  if (!requiredApproval) {
    if (!plan) return { kind: 'signature-required' }
    const { transaction } = plan
    const options = {
      rheaSwapBinding: binding,
      feeSelection: feeSelection(false),
      executionMode,
      debugRequestId
    }
    const review =
      source.asset.asset.kind === 'native' && transaction.data === '0x'
        ? await measure('evm-prepare-transfer', () =>
            wallet.prepareTransfer(
              {
                assetId: source.asset.asset.id,
                recipient: transaction.to,
                amountRaw: transaction.value
              },
              options
            )
          )
        : await measure('evm-prepare-contract-call', () =>
            wallet.prepareContractCall(callIntent(transaction), options)
          )
    return { kind: 'prepared', transfer: prepared(review), afterApproval: null }
  }

  if (!capabilities.approval) {
    return { kind: 'blocked', notice: 'This route requires a token approval that is unavailable.' }
  }
  let swapPlan = input.allowCombinedApproval && capabilities.combinedApproval ? plan : null
  if (swapPlan?.transaction.value === '0') {
    swapPlan = await measureRead('evm-estimate-swap-gas-after-approval', () =>
      rhea.getEvmTransactionPlan(quoteHandle, { binding, executionMode })
    )
    if (!input.isCurrent()) return { kind: 'cancelled' }
  }
  const approvalReview = await measure('evm-prepare-approval', () =>
    wallet.prepareContractCall(callIntent(requiredApproval.transaction), {
      feeSelection: feeSelection(true),
      executionMode,
      debugRequestId
    })
  )
  const transfer = prepared(approvalReview)
  const afterApproval = {
    approval: Object.freeze({
      token: requiredApproval.transaction.to,
      spender: requiredApproval.spender,
      amountRaw: requiredApproval.amountRaw
    })
  }
  if (!swapPlan) return { kind: 'prepared', transfer, afterApproval }

  const summary = approvalReview.review.summary
  const fee =
    summary.schema === 'evm.transaction.v1'
      ? assessCombinedSwapFee(
          swapPlan,
          summary.fields,
          source.networkFeeAsset.balance.availableRaw,
          // The payer is chosen on the review, which blocks a wallet payer that cannot cover fees.
          true
        )
      : null
  if (!fee || fee.kind === 'blocked') {
    await reject(transfer).catch(() => {})
    return {
      kind: 'blocked',
      reason: fee?.reason,
      notice:
        fee?.reason === 'insufficient-funds'
          ? `Insufficient ${source.networkFeeAsset.metadata.symbol} to cover this swap and its network fees.`
          : 'Could not prepare the token approval fee. Try again.'
    }
  }
  if (fee.kind === 'separate') return { kind: 'prepared', transfer, afterApproval }
  return {
    kind: 'prepared',
    transfer,
    afterApproval: {
      ...afterApproval,
      combined: { limit: fee.limit, binding, feeSelection: feeSelection(false) }
    }
  }
}

type WalletReviewInput = Omit<RheaEvmReviewInput, 'source' | 'execution'> & {
  readonly source: WalletOwnedQuoteAsset
  readonly review: RheaSwapReviewView
  readonly stationPaysGas?: boolean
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
  const { kind, target, amountRaw } = review.execution
  if (source.family === 'bitcoin' && kind === 'bitcoin-transfer') {
    if (!target || amountRaw !== review.amountIn) {
      throw new Error('Bitcoin transaction amount differs from the quote. Get a new quote.')
    }
    const transfer = await measure('bitcoin-prepare-deposit', () =>
      quoteDepositTransferClient.prepare({
        source,
        depositAddress: target,
        amountRaw: review.amountIn,
        rheaSwapBinding: binding,
        feeTier: input.feeTier
      })
    )
    return { kind: 'prepared', transfer, afterApproval: null }
  }
  if (source.family === 'evm' && (kind === 'evm-transaction' || kind === 'evm-signature')) {
    const reviewed = await prepareRheaEvmReview({ ...input, source, execution: kind })
    if (reviewed.kind !== 'signature-required') return reviewed
  } else if (
    !(source.family === 'solana' && kind === 'solana-transaction') &&
    !(source.family === 'near' && kind === 'near-transaction-batch')
  ) {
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

export interface RheaEvmFeeEstimate {
  readonly maximumNetworkFee: string
  readonly feeEstimate: EvmFeeEstimate
  readonly feeSelection: EvmFeeSelection
  readonly afterApproval: PendingRheaEvmAfterApproval | null
}

export async function estimateRheaEvmReview(
  input: RheaEvmReviewInput & { readonly stationPaysGas?: boolean },
  { rhea, wallet }: ReviewClients = {
    rhea: rheaSwapClient,
    wallet: evmWalletClient,
    reject: quoteDepositTransferClient.reject
  }
): Promise<
  | { kind: 'estimated'; estimate: RheaEvmFeeEstimate }
  | {
      kind: 'blocked'
      notice: string
      reason?: 'insufficient-funds' | 'approval-fee-unavailable'
    }
  | { kind: 'signature-required' }
  | { kind: 'cancelled' }
> {
  const { source, execution, binding, executionMode, measure, measureRead } = input
  if (
    execution === 'evm-signature' ? !input.capabilities.typedData : !input.capabilities.transaction
  ) {
    return { kind: 'blocked', notice: 'This account cannot sign this route. Choose another route.' }
  }
  const { quoteHandle } = binding
  const chainId = source.chain.chain.id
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
      getTokenAllowance: wallet.getTokenAllowance
    })
  )
  if (!input.isCurrent()) return { kind: 'cancelled' }

  const feeSelection = (forApproval: boolean): EvmFeeSelection => {
    if (input.feeEdit?.approval === forApproval) return input.feeEdit.selection
    if (input.customFee?.approval === forApproval) return input.customFee.selection
    return { kind: 'tier', tier: input.feeTier }
  }
  const callIntent = (call: RheaSwapEvmCallView) => ({
    chainId,
    contractAddress: call.to,
    valueRaw: call.value,
    calldata: call.data
  })
  const estimateCall = (
    transaction: RheaSwapEvmCallView,
    forApproval: boolean
  ): Promise<EvmFeeEstimate> => {
    const options = {
      feeSelection: feeSelection(forApproval),
      executionMode,
      stationPaysGas: true
    }
    return source.asset.asset.kind === 'native' && transaction.data === '0x' && !forApproval
      ? wallet.estimateTransferFee(
          {
            assetId: source.asset.asset.id,
            recipient: transaction.to,
            amountRaw: transaction.value
          },
          options
        )
      : wallet.estimateContractCallFee(callIntent(transaction), options)
  }

  if (!requiredApproval) {
    if (!plan) return { kind: 'signature-required' }
    const feeEstimate = await measure('evm-estimate-swap', () =>
      estimateCall(plan.transaction, false)
    )
    return {
      kind: 'estimated',
      estimate: {
        maximumNetworkFee: feeEstimate.maximumFeeWei,
        feeEstimate,
        feeSelection: feeSelection(false),
        afterApproval: null
      }
    }
  }

  if (!input.capabilities.approval) {
    return { kind: 'blocked', notice: 'This route requires a token approval that is unavailable.' }
  }
  let swapPlan = input.allowCombinedApproval && input.capabilities.combinedApproval ? plan : null
  if (swapPlan?.transaction.value === '0') {
    swapPlan = await measureRead('evm-estimate-swap-gas-after-approval', () =>
      rhea.getEvmTransactionPlan(quoteHandle, { binding, executionMode })
    )
    if (!input.isCurrent()) return { kind: 'cancelled' }
  }
  const approvalEstimate = await measure('evm-estimate-approval', () =>
    estimateCall(requiredApproval.transaction, true)
  )
  const afterApproval: PendingRheaEvmAfterApproval = {
    approval: Object.freeze({
      token: requiredApproval.transaction.to,
      spender: requiredApproval.spender,
      amountRaw: requiredApproval.amountRaw
    })
  }
  if (!swapPlan) {
    return {
      kind: 'estimated',
      estimate: {
        maximumNetworkFee: approvalEstimate.maximumFeeWei,
        feeEstimate: approvalEstimate,
        feeSelection: feeSelection(true),
        afterApproval
      }
    }
  }
  const fee = assessCombinedSwapFee(
    swapPlan,
    {
      maximumFeeWei: approvalEstimate.maximumFeeWei,
      maxFeePerGasWei: approvalEstimate.maxFeePerGasWei,
      gasPriceWei: approvalEstimate.gasPriceWei ?? null
    },
    source.networkFeeAsset.balance.availableRaw,
    true
  )
  if (!fee || fee.kind === 'blocked') {
    return {
      kind: 'blocked',
      reason: fee?.reason,
      notice:
        fee?.reason === 'insufficient-funds'
          ? `Insufficient ${source.networkFeeAsset.metadata.symbol} to cover this swap and its network fees.`
          : 'Could not prepare the token approval fee. Try again.'
    }
  }
  if (fee.kind === 'separate') {
    return {
      kind: 'estimated',
      estimate: {
        maximumNetworkFee: approvalEstimate.maximumFeeWei,
        feeEstimate: approvalEstimate,
        feeSelection: feeSelection(true),
        afterApproval
      }
    }
  }
  return {
    kind: 'estimated',
    estimate: {
      maximumNetworkFee: (fee.limit.approvalFeeWei + fee.limit.swapFeeWei).toString(),
      feeEstimate: approvalEstimate,
      feeSelection: feeSelection(true),
      afterApproval: {
        ...afterApproval,
        combined: { limit: fee.limit, binding, feeSelection: feeSelection(false) }
      }
    }
  }
}
