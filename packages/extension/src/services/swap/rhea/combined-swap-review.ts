import { inflateGasStationGas } from '@/core/chains/evm/fee-selection'
import type { EvmTransactionSummary } from '@/core/keyring/domain'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain/protocol'
import type { RheaSwapEvmTransactionPlan, RheaSwapQuoteView } from './rhea-swap-model'
import type { SwapBuild } from '@/services/clients/crosschain-dex/protocol'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'

export interface CombinedSwapFeeLimit {
  readonly approvalFeeWei: bigint
  readonly swapFeeWei: bigint
  readonly maxFeePerGasWei: bigint
}

export function getCombinedApprovalReviewIssue({
  binding,
  quote,
  build,
  plan,
  summary
}: {
  binding: RheaSwapTransactionBinding
  quote: RheaSwapQuoteView
  build: SwapBuild
  plan: RheaSwapEvmTransactionPlan
  summary: EvmTransactionSummary
}): 'quote-expired-or-changed' | 'swap-plan-changed' | 'approval-plan-changed' | null {
  if (
    plan.executionId !== binding.executionId ||
    getRheaSwapQuoteDeadline(quote) !== binding.expiresAt
  )
    return 'quote-expired-or-changed'
  if (
    binding.originAmountRaw !== build.amountIn ||
    build.minAmountOut !== binding.destination.minimumAmountRaw ||
    build.estimatedOut !== binding.destination.expectedAmountRaw ||
    plan.transaction.to.toLowerCase() !== binding.sourceTarget.toLowerCase()
  )
    return 'swap-plan-changed'
  const expected = plan.approval?.transaction
  if (
    !expected ||
    binding.origin.chainId !== summary.chainId ||
    summary.fields.maximumFeeWei === '0' ||
    !matchesReviewedEvmCall(summary, expected, binding.sender)
  )
    return 'approval-plan-changed'
  return null
}

export function assessCombinedSwapFee(
  {
    transaction,
    walletGasLimit
  }: Pick<RheaSwapEvmTransactionPlan, 'transaction' | 'walletGasLimit'>,
  approval: Pick<
    EvmTransactionSummary['fields'],
    'maximumFeeWei' | 'maxFeePerGasWei' | 'gasPriceWei'
  >,
  availableWei: string,
  stationPaysGas = false
):
  | { kind: 'combined'; limit: CombinedSwapFeeLimit }
  | { kind: 'separate'; reason: 'swap-gas-unavailable' | 'native-value-required' }
  | { kind: 'blocked'; reason: 'insufficient-funds' | 'approval-fee-unavailable' } {
  const maxFeePerGasWei = BigInt(approval.maxFeePerGasWei ?? approval.gasPriceWei ?? '0')
  const approvalFeeWei = BigInt(approval.maximumFeeWei)
  if (maxFeePerGasWei <= 0n || approvalFeeWei <= 0n) {
    return { kind: 'blocked', reason: 'approval-fee-unavailable' }
  }
  const available = BigInt(availableWei)
  const principal = BigInt(transaction.value)
  if (stationPaysGas ? principal > available : approvalFeeWei + principal > available) {
    return { kind: 'blocked', reason: 'insufficient-funds' }
  }
  if (transaction.value !== '0') return { kind: 'separate', reason: 'native-value-required' }
  const gasLimit = BigInt(walletGasLimit ?? '0')
  if (gasLimit <= 0n) return { kind: 'separate', reason: 'swap-gas-unavailable' }
  const swapFeeWei = gasLimit * maxFeePerGasWei
  if (!stationPaysGas && approvalFeeWei + swapFeeWei > available) {
    return { kind: 'blocked', reason: 'insufficient-funds' }
  }
  return { kind: 'combined', limit: { approvalFeeWei, swapFeeWei, maxFeePerGasWei } }
}

export function getReviewedCombinedSwapFeeLimit(
  plan: RheaSwapEvmTransactionPlan,
  approval: EvmTransactionSummary['fields'],
  budgetWei: string,
  gasStationBuffer = false
): CombinedSwapFeeLimit | null {
  const fee = assessCombinedSwapFee(plan, approval, budgetWei)
  if (fee.kind !== 'combined') return null
  const { limit } = fee
  const swapFeeWei = gasStationBuffer ? inflateGasStationGas(limit.swapFeeWei) : limit.swapFeeWei
  return limit.approvalFeeWei + swapFeeWei === BigInt(budgetWei) ? { ...limit, swapFeeWei } : null
}

function matchesReviewedEvmCall(
  summary: EvmTransactionSummary,
  original: RheaSwapEvmTransactionPlan['transaction'],
  owner: string
): boolean {
  const fields = summary.fields
  return (
    summary.chainId === `eip155:${original.chainId}` &&
    fields.from.toLowerCase() === owner.toLowerCase() &&
    fields.to?.toLowerCase() === original.to.toLowerCase() &&
    fields.calldata.encoding === 'hex' &&
    fields.calldata.value.toLowerCase() === original.data.toLowerCase() &&
    fields.valueWei === original.value
  )
}

export function getCombinedSwapReviewIssue(
  summary: EvmTransactionSummary,
  limit: Pick<CombinedSwapFeeLimit, 'swapFeeWei' | 'maxFeePerGasWei'>,
  original: RheaSwapEvmTransactionPlan['transaction'],
  owner: string
): 'transaction-changed' | 'fee-cap-exceeded' | null {
  if (!matchesReviewedEvmCall(summary, original, owner)) return 'transaction-changed'
  const fields = summary.fields
  if (
    BigInt(fields.maximumFeeWei) > limit.swapFeeWei ||
    BigInt(fields.maxFeePerGasWei ?? fields.gasPriceWei ?? '0') > limit.maxFeePerGasWei
  )
    return 'fee-cap-exceeded'
  return null
}
