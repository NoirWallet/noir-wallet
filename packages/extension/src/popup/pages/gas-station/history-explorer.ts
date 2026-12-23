import { getNearNetworkConfig, getSolanaNetworkConfig } from '@/config/networks'
import { getZcashChainId } from '@/core/chains/registry'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import type { Network } from '@/types'
import type { GasStationChain } from './api/endpoints'

function walletChainId(chain: GasStationChain, network: Network): string {
  if (chain.chain_family === 'evm') return `eip155:${chain.chain_id}`
  if (chain.chain_family === 'near') return getNearNetworkConfig(network).chainId
  if (chain.chain_family === 'solana') {
    return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
  }
  if (chain.chain_family === 'zec') return getZcashChainId(network)
  return ''
}

export function gasStationHistoryExplorerUrl(
  chainName: string | null,
  txHash: string | null,
  chains: readonly GasStationChain[] | null,
  network: Network
): string {
  const hash = txHash?.trim() ?? ''
  if (!chainName || !hash || !chains) return ''
  const listed = chains.find(chain => chain.chain === chainName)
  if (!listed) return ''
  const chainId = walletChainId(listed, network)
  return chainId ? formatChainTransactionExplorerUrl(chainId, hash, network) : ''
}
