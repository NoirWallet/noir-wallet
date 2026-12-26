import type { TransactionGraph } from '@/core/transactions/domain'
import { isRheaIntentsRoute } from '@/core/transactions/domain'

export function readSwapDestinationReceipt(graph: TransactionGraph) {
  const binding = graph.root.intent?.protocol
  if (
    graph.root.kind !== 'swap' ||
    graph.root.status === 'failed' ||
    !binding ||
    (binding.provider === 'rhea-cross-chain-dex' && !isRheaIntentsRoute(binding.router))
  ) {
    return null
  }
  const { chainId, recipient } = binding.destination
  const destination = graph.segments.find(
    segment =>
      segment.role === 'destination' &&
      segment.target.kind === 'onchain' &&
      segment.target.chainId === chainId &&
      segment.status !== 'failed'
  )
  const hash = destination?.evidence?.transactionHash
  if (!hash) return null
  return { chainId, recipient, hash }
}
