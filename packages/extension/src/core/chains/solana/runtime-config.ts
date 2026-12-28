import { getSolanaNetworkConfig, type SolanaNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'
import { resolveRuntimeRpcConfig } from '../chain-endpoint-settings'

const RETIRED_SOLANA_RPC_URLS = new Set([
  'https://solana.api.onfinality.io/public',
  'https://api.mainnet-beta.solana.com/'
])

export function resolveSolanaRuntimeNetworkConfig(
  networkMode: Network,
  settingsValue?: unknown
): SolanaNetworkConfig {
  const network = getSolanaNetworkConfig(networkMode === 'mainnet' ? 'mainnet' : 'devnet')
  return resolveRuntimeRpcConfig(network, settingsValue, 'solana-json-rpc', RETIRED_SOLANA_RPC_URLS)
}
