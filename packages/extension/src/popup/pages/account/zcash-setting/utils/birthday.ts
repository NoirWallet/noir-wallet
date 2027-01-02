import { DedupPromise } from '@/lib/async-utils'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

const BLOCK_TIME_CACHE_TTL_MS = 60_000
const blockTimeCache = new Map<string, { timestamp: number; fetchedAt: number }>()
const pendingBlockTimes = new Map<string, DedupPromise<number>>()

export async function getCachedBlockTime(height: number): Promise<number> {
  const key = `${DEFAULT_NETWORK}:${height}`
  const cached = blockTimeCache.get(key)
  if (cached) {
    const age = Date.now() - cached.fetchedAt
    if (age >= 0 && age < BLOCK_TIME_CACHE_TTL_MS) return cached.timestamp
    blockTimeCache.delete(key)
  }

  let pending = pendingBlockTimes.get(key)
  if (!pending) {
    pending = new DedupPromise<number>()
    pendingBlockTimes.set(key, pending)
  }

  try {
    return await pending.run(
      () => zcashWalletRuntimeClient.getBlockTime(height),
      timestamp => {
        blockTimeCache.set(key, { timestamp, fetchedAt: Date.now() })
      }
    )
  } finally {
    if (pendingBlockTimes.get(key) === pending) pendingBlockTimes.delete(key)
  }
}
