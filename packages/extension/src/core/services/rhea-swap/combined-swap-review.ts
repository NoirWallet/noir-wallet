import type { EvmTransactionSummary } from '@/core/keyring/domain'
import type { RheaSwapEvmTransactionPlan } from './rhea-swap-model'

export interface CombinedSwapFeeLimit {
  readonly approvalFeeWei: bigint
  readonly swapFeeWei: bigint
  readonly maxFeePerGasWei: bigint
}

export function getCombinedSwapFeeLimit(
  {
    transaction,
    walletGasLimit
  }: Pick<RheaSwapEvmTransactionPlan, 'transaction' | 'walletGasLimit'>,
  approval: EvmTransactionSummary['fields'],
  availableWei: string
): CombinedSwapFeeLimit | null {
  if (transaction.value !== '0' || walletGasLimit === undefined) return null
  const gasLimit = BigInt(walletGasLimit)
  const maxFeePerGasWei = BigInt(approval.maxFeePerGasWei ?? approval.gasPriceWei ?? '0')
  if (gasLimit === 0n || maxFeePerGasWei === 0n) return null
  const approvalFeeWei = BigInt(approval.maximumFeeWei)
  const swapFeeWei = gasLimit * maxFeePerGasWei
  if (approvalFeeWei + swapFeeWei > BigInt(availableWei)) return null
  return { approvalFeeWei, swapFeeWei, maxFeePerGasWei }
}

export function getCombinedSwapReviewIssue(
  summary: EvmTransactionSummary,
  limit: CombinedSwapFeeLimit,
  original: RheaSwapEvmTransactionPlan['transaction'],
  owner: string
): 'transaction-changed' | 'fee-cap-exceeded' | null {
  const fields = summary.fields
  if (
    summary.chainId !== `eip155:${original.chainId}` ||
    fields.from.toLowerCase() !== owner.toLowerCase() ||
    fields.to?.toLowerCase() !== original.to.toLowerCase() ||
    fields.calldata.encoding !== 'hex' ||
    fields.calldata.value.toLowerCase() !== original.data.toLowerCase() ||
    fields.valueWei !== original.value
  )
    return 'transaction-changed'
  if (
    BigInt(fields.maximumFeeWei) > limit.swapFeeWei ||
    BigInt(fields.maxFeePerGasWei ?? fields.gasPriceWei ?? '0') > limit.maxFeePerGasWei
  )
    return 'fee-cap-exceeded'
  return null
}
