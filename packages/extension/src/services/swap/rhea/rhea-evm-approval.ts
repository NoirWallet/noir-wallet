import type { RheaSwapEvmTransactionPlan } from '@/services/swap/rhea'
import type { EvmWalletClient } from '@/services/chains/evm/evm-wallet-client'
import { waitForDelayOrAbort, withTimeout } from '@/lib/async-utils'

interface RheaAllowanceInput {
  readonly approval: RheaSwapEvmTransactionPlan['approval']
  readonly chainId: string
  readonly owner: string
  readonly executionMode: 'main' | 'private'
  readonly getTokenAllowance: EvmWalletClient['getTokenAllowance']
}

export async function requiredRheaEvmApproval(
  input: RheaAllowanceInput
): Promise<RheaSwapEvmTransactionPlan['approval']> {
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

export function rheaAllowanceDeadline(confirmedAt: number): number {
  return confirmedAt + 60_000
}

export async function waitForRheaEvmAllowance(
  input: RheaAllowanceInput,
  now: () => number,
  expiresAt: number
): Promise<void> {
  const deadline = Math.min(rheaAllowanceDeadline(now()), expiresAt)
  let remaining = deadline - now()
  while (remaining > 0) {
    const required = await withTimeout(requiredRheaEvmApproval(input), remaining, 'Token allowance')
    remaining = deadline - now()
    if (remaining <= 0) break
    if (!required) return
    await waitForDelayOrAbort(Math.min(2_500, remaining))
    remaining = deadline - now()
  }
  throw new Error('Token allowance was not confirmed in time. Review the swap again.')
}
