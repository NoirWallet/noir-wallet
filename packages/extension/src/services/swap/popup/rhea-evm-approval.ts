import type { RheaSwapEvmTransactionPlan } from '@/services/swap/providers/rhea'
import type { KeySource } from '@/types/wallet'
import type { EvmWalletClient } from '../../../popup/services/evm-wallet-client'
export {
  canContinueCombinedSwap,
  getCombinedSwapFeeLimit,
  type CombinedSwapFeeLimit
} from '@/services/swap/providers/rhea/combined-swap-review'

export async function requiredRheaEvmApproval(input: {
  readonly approval: RheaSwapEvmTransactionPlan['approval']
  readonly chainId: string
  readonly owner: string
  readonly executionMode: 'main' | 'private'
  readonly getTokenAllowance: EvmWalletClient['getTokenAllowance']
  readonly keySource?: KeySource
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
  if (input.keySource === 'keystone') {
    throw new Error('ERC-20 approval Swap routes are not yet supported with Keystone')
  }
  return input.approval
}
