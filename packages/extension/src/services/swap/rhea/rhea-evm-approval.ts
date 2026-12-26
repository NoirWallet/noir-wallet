import type { RheaSwapEvmTransactionPlan } from '@/services/swap/rhea'
import type { EvmWalletClient } from '@/services/chains/evm/evm-wallet-client'

export async function requiredRheaEvmApproval(input: {
  readonly approval: RheaSwapEvmTransactionPlan['approval']
  readonly chainId: string
  readonly owner: string
  readonly executionMode: 'main' | 'private'
  readonly getTokenAllowance: EvmWalletClient['getTokenAllowance']
}): Promise<RheaSwapEvmTransactionPlan['approval']> {
  if (!input.approval) return null
  const allowanceRaw = await input.getTokenAllowance(
    input.chainId,
    input.approval.transaction.to,
    input.approval.spender,
    input.owner,
    input.executionMode
  )
  if (BigInt(allowanceRaw) >= BigInt(input.approval.amountRaw)) return null
  return input.approval
}
