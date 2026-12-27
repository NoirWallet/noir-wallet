import { parseAssetId } from '@/core/chains/registry'
import type { RheaSwapToken } from '@/core/swap/rhea-swap-request'
import { parseSwapSearchResults } from '@/core/tokens/swap-search'
import { waitForSharedPromise } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import { verifySolanaMint } from './solana-mint'
import { inspectTokenAddress } from './token-address-discovery'

let retryAt = 0

export async function searchSwapTokens(
  query: string,
  chainIds: string[],
  signal: AbortSignal
): Promise<RheaSwapToken[]> {
  if (signal.aborted || Date.now() < retryAt) return []
  try {
    const response = await request(new URL('/v1/tokens/search', __EVM_HISTORY_API_ORIGIN__), {
      json: { query, chainIds },
      signal,
      timeoutMs: 5_000,
      maxBytes: 128 * 1024,
      responseType: 'response',
      acceptHttpErrors: 'status-only'
    })
    if (response.status === 429 && !signal.aborted) {
      const seconds = Number(response.headers.get('retry-after') ?? 30)
      retryAt =
        Date.now() + Math.min(300, Math.max(1, Number.isFinite(seconds) ? seconds : 30)) * 1000
    }
    if (!response.ok || signal.aborted) return []
    return parseSwapSearchResults(await response.json(), chainIds)
  } catch {
    return []
  }
}

export async function verifySwapSearchToken(token: RheaSwapToken, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(10_000)])
  signal.throwIfAborted()
  const { chainId, reference: contractAddress } = parseAssetId(token.assetId)
  if (token.rheaChainId === 'solana') {
    return verifySolanaMint({ chainId, contractAddress, decimals: token.decimals }, signal)
  }
  const { candidate } = await waitForSharedPromise(
    inspectTokenAddress({ chainId, contractAddress }),
    signal
  )
  if (
    candidate.assetId !== token.assetId ||
    candidate.metadata.decimals !== token.decimals ||
    candidate.metadata.symbol.toLowerCase() !== token.symbol.toLowerCase()
  ) {
    throw new Error('Token search metadata does not match the contract')
  }
}
