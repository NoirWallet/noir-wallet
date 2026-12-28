import { findChainEndpointOverride } from '@/core/chains/chain-endpoint-settings'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana/solana-configured-rpc-client'
import { parseSolanaPublicKey } from '@/infrastructure/chains/solana/solana-rpc-client'

export async function verifySolanaMint(
  input: { chainId: string; contractAddress: string; decimals: number },
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const settings = getActiveChainEndpointSettings()
  const network = resolveSolanaRuntimeNetworkConfig('mainnet', settings)
  if (input.chainId !== network.chainId) throw new Error('Unsupported Solana mint chain')
  const address = parseSolanaPublicKey(input.contractAddress)
  const { decimals } = input
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error('Invalid Solana mint decimals')
  }

  const rpc = createConfiguredSolanaRpcClient(network)
  if (findChainEndpointOverride(settings, network.chainId)?.rpc) {
    await rpc.assertExpectedChain(signal)
  }
  const mintDecimals = await rpc.getMintDecimals(address, signal)
  signal.throwIfAborted()
  if (mintDecimals === null) throw new Error('Solana mint account was not found')
  if (mintDecimals !== decimals) throw new Error('Solana mint decimals do not match')
}
