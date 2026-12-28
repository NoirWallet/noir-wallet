import {
  parseEvmConfirmationFeeCaps,
  projectEvmConfirmationEstimate,
  readEvmConfirmationSample,
  type EvmConfirmationEstimate,
  type EvmConfirmationFeeCaps
} from '@/core/chains/evm/confirmation-estimate'
import type { EvmDAppReadRpc } from '@/infrastructure/chains/evm/evm-rpc-client'

export async function estimateEvmFirstConfirmation(
  rpc: Pick<EvmDAppReadRpc, 'requestDAppRead'>,
  request: EvmConfirmationFeeCaps & { readonly chainId: string },
  signal: AbortSignal,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<EvmConfirmationEstimate | null> {
  const fees = parseEvmConfirmationFeeCaps(request)
  if (!fees) return null
  const sample = readEvmConfirmationSample(
    await rpc.requestDAppRead('eth_feeHistory', ['0x14', 'latest', [90]], signal)
  )
  if (!sample) return null
  const [firstBlock, lastBlock] = await Promise.all([
    rpc.requestDAppRead('eth_getBlockByNumber', [sample.firstNumber, false], signal),
    rpc.requestDAppRead('eth_getBlockByNumber', [sample.lastNumber, false], signal)
  ])
  return projectEvmConfirmationEstimate(sample, fees, firstBlock, lastBlock, nowSeconds)
}
