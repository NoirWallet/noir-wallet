import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import {
  createFastNearAccountTokenClient,
  createConfiguredNearRpcClient,
  readNearPortfolioSource,
  type ReadNearPortfolioSourceInput
} from '@/infrastructure/chains/near'
import {
  createConfiguredSolanaRpcClient,
  readSolanaPortfolioSource,
  type ReadSolanaPortfolioSourceInput
} from '@/infrastructure/chains/solana'
import type { Network } from '@/types'

export function createSolanaBalanceSource(network: Network, settings?: ChainEndpointSettings) {
  const { chainId, rpcUrl } = resolveSolanaRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredSolanaRpcClient({ chainId, rpcUrl })
  return {
    chainId,
    readSource: (input: Omit<ReadSolanaPortfolioSourceInput, 'rpc'>) =>
      readSolanaPortfolioSource({ ...input, rpc })
  }
}

export function createNearBalanceSource(network: Network, settings?: ChainEndpointSettings) {
  const { chainId, rpcUrl } = resolveNearRuntimeNetworkConfig(network, settings)
  const rpc = createConfiguredNearRpcClient({ chainId, rpcUrl })
  const tokenInventory = createFastNearAccountTokenClient({ chainId })
  return {
    chainId,
    readSource: (input: Omit<ReadNearPortfolioSourceInput, 'rpc' | 'tokenInventory'>) =>
      readNearPortfolioSource({ ...input, rpc, tokenInventory })
  }
}
