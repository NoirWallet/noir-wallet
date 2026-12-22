import type { RheaSwapEvmCallView } from '@/core/services/rhea-swap'
import {
  assessCombinedSwapFee,
  type CombinedSwapFeeLimit
} from '@/core/services/rhea-swap/combined-swap-review'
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
import { rheaSwapClient } from './rhea-swap-client'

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
  readonly isHardwareWallet: boolean
  readonly isLedgerWallet: boolean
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
  const isKeystone = input.isHardwareWallet && !input.isLedgerWallet
  if (execution === 'evm-signature' && isKeystone) {
    throw new Error('EVM signature Swap routes are not supported with Keystone')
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

  if (isKeystone) {
    throw new Error('ERC-20 approval Swap routes are not yet supported with Keystone')
  }
  let swapPlan = input.allowCombinedApproval && !input.isHardwareWallet ? plan : null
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
      ? assessCombinedSwapFee(swapPlan, summary.fields, source.networkFeeAsset.balance.availableRaw)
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
      ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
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

  let swapPlan = input.allowCombinedApproval && !input.isHardwareWallet ? plan : null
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
    input.stationPaysGas === true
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
