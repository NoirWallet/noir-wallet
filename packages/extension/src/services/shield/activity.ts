import type { ActivityItem } from '@/core/activity'
import { getZcashChainId } from '@/core/chains/registry'

const ZCASH_CHAIN_IDS = new Set([getZcashChainId('mainnet'), getZcashChainId('testnet')])

export function isZcashChainId(chainId: string): boolean {
  return ZCASH_CHAIN_IDS.has(chainId)
}

export function hasConfidentialIntentsSegment(item: ActivityItem): boolean {
  return item.segments.some(
    segment =>
      segment.target.kind === 'protocol' && segment.target.provider === 'Confidential Intents'
  )
}

export function hasZcashActivity(item: ActivityItem): boolean {
  return (
    item.source === 'zcash-v1' ||
    item.segments.some(
      segment => segment.target.kind === 'onchain' && isZcashChainId(segment.target.chainId)
    )
  )
}

export function isConfidentialFundingRecord(item: ActivityItem): boolean {
  return item.source === 'wallet-v2' && item.id.startsWith('tx:confidential:')
}
