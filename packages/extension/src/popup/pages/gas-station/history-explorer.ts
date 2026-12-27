import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import type { Network } from '@/types'
import type { GasStationChain } from '@/core/gas-station/catalog-types'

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
  const family = listed.chain_family
  if (family === 'evm')
    return formatExplorerUrl(`eip155:${listed.chain_id}`, hash, 'transaction', network)
  if (family === 'near' || family === 'solana' || family === 'zec')
    return formatExplorerUrl(family, hash, 'transaction', network)
  return ''
}
