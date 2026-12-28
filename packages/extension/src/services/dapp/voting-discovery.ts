import type { VotingDiscovery } from '@/core/worker/types'
import { InFlightRequests } from '@/lib/async-utils'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import { parseVotingDate, parseVotingDiscovery } from '@/core/zcash/voting'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

const cacheKey = `voting_catalog:${DEFAULT_NETWORK}`
const previewLifetime = 10 * 60_000
const requests = new InFlightRequests<VotingDiscovery>()

export async function readVotingPreview(): Promise<VotingDiscovery | null> {
  try {
    const entry: unknown = (await chrome.storage.session.get(cacheKey))[cacheKey]
    if (!isRuntimeRecord(entry) || typeof entry.updatedAt !== 'number') return null
    const age = Date.now() - entry.updatedAt
    if (!Number.isFinite(age) || age < 0 || age >= previewLifetime) return null
    const preview = parseVotingDiscovery(entry.catalog)
    if (preview.accepted.some(round => parseVotingDate(round.endsAt).getTime() <= Date.now()))
      return null
    return preview
  } catch {
    return null
  }
}

export function discoverVotingRounds(walletId: string, accountId: string) {
  const key = JSON.stringify([DEFAULT_NETWORK, walletId, accountId])
  return (
    requests.get(key) ??
    requests.start([key], async () => {
      const result = parseVotingDiscovery(
        await zcashWalletRuntimeClient.voting<unknown>({
          walletId,
          accountId,
          action: 'discoverRounds'
        })
      )
      const catalog = {
        ...result,
        rejected: [],
        display: result.display.map(item => ({ ...item, proposalDescriptions: [] }))
      }
      void chrome.storage.session
        .set({ [cacheKey]: { updatedAt: Date.now(), catalog } })
        .catch(() => {})
      return result
    })
  )
}
