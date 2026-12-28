import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import {
  EvmRpcError,
  evmStationEstimateOverrideBalance,
  isEvmStateOverrideUnsupported,
  type EvmSequentialSimulationRpc,
  type EvmTransactionRpc
} from '@/infrastructure/chains/evm/evm-rpc-client'
import { withFetchBatchTimeout } from '@/lib/fetch'
import type { RheaSwapEvmTransactionPlan } from './rhea-swap-model'

const BNB_SWAP_REVIEW_GAS_LIMIT = '1000000'
const RECOVERABLE_SWAP_GAS_ERRORS = new Set([
  'unauthorized',
  'network-unavailable',
  'rate-limited',
  'timeout',
  'cancelled',
  'invalid-response'
])

export type RheaEvmReviewSimulation = (
  plan: RheaSwapEvmTransactionPlan,
  sender: string
) => Promise<string | null | undefined>

export function simulateRheaEvmReview(
  rpc: EvmSequentialSimulationRpc & Pick<EvmTransactionRpc, 'getNativeBalance'>,
  sender: string,
  approval: NonNullable<RheaSwapEvmTransactionPlan['approval']>['transaction'],
  transaction: RheaSwapEvmTransactionPlan['transaction']
): Promise<string | null> {
  const toCall = ({ to, data, value }: typeof transaction) => ({
    from: sender,
    to,
    data,
    valueRaw: value
  })
  return withFetchBatchTimeout(DEFAULT_REQUEST_TIMEOUT_MS, async signal => {
    const preceding = toCall(approval)
    const swap = toCall(transaction)
    const nativeBalance = BigInt(await rpc.getNativeBalance(sender, signal))
    const stateOverride = {
      address: sender,
      balanceRaw: evmStationEstimateOverrideBalance(nativeBalance, BigInt(transaction.value))
    }
    try {
      return await rpc.estimateGasAfterCall(preceding, swap, signal, stateOverride)
    } catch (error) {
      if (!isEvmStateOverrideUnsupported(error)) throw error
      return rpc.estimateGasAfterCall(preceding, swap, signal)
    }
  })
}

export async function estimateRheaEvmReviewGasLimit(
  plan: RheaSwapEvmTransactionPlan,
  sender: string,
  simulate: RheaEvmReviewSimulation
): Promise<string | undefined> {
  if (!plan.approval || plan.transaction.value !== '0' || plan.walletGasLimit !== undefined) {
    return undefined
  }

  let estimate: Awaited<ReturnType<RheaEvmReviewSimulation>>
  try {
    estimate = await simulate(plan, sender)
  } catch (error) {
    if (
      !(error instanceof EvmRpcError) ||
      (!RECOVERABLE_SWAP_GAS_ERRORS.has(error.code) &&
        !(error.rpcMethod === 'eth_simulateV1' && error.rpcCode === -32601))
    ) {
      throw error
    }
    console.error(error)
    estimate = null
  }
  if (estimate === undefined) return undefined
  return estimate ?? (plan.transaction.chainId === 56 ? BNB_SWAP_REVIEW_GAS_LIMIT : undefined)
}
