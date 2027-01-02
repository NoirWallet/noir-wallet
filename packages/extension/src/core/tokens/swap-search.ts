import type { RheaSwapToken } from '@/core/swap/rhea-swap-request'

export function tokenNameQuery(search: string): string | null {
  const query = search.trim().normalize('NFC')
  if (
    query.length < 2 ||
    query.length > 128 ||
    [...query].length > 64 ||
    !/^[\p{L}\p{M}\p{N}\p{So} $._'&+()-]+$/u.test(query) ||
    /0x|[a-z0-9]{28}/i.test(query) ||
    query.split(/\s+/).length > 6
  )
    return null
  return query
}

export function swapContractKey(token: RheaSwapToken): string {
  const address = /^[1-9]\d*$/.test(token.rheaChainId)
    ? token.rheaAddress.toLowerCase()
    : token.rheaAddress
  return `${token.rheaChainId}:${address}`
}

export function findVerifiedSwapSearchToken(
  tokens: readonly RheaSwapToken[],
  verified: RheaSwapToken
): RheaSwapToken | undefined {
  const contractKey = swapContractKey(verified)
  return tokens.find(
    candidate =>
      swapContractKey(candidate) === contractKey &&
      candidate.decimals === verified.decimals &&
      candidate.symbol.toLowerCase() === verified.symbol.toLowerCase()
  )
}

export function resolveSwapSearchResults(
  hits: readonly RheaSwapToken[],
  catalog: readonly RheaSwapToken[],
  hidden: ReadonlySet<string>,
  excludeAssetId?: string
) {
  const local = new Map<string, RheaSwapToken>()
  for (const token of catalog) {
    const key = swapContractKey(token)
    if (!local.has(key) || token.assetId === excludeAssetId) local.set(key, token)
  }
  const remote = new Set<RheaSwapToken>()
  const tokens: RheaSwapToken[] = []
  for (const hit of hits) {
    if (hidden.has(hit.assetId) || hit.assetId === excludeAssetId) continue
    const existing = local.get(swapContractKey(hit))
    if (existing) {
      if (
        !existing.isNative &&
        existing.decimals === hit.decimals &&
        !hidden.has(existing.assetId) &&
        existing.assetId !== excludeAssetId
      )
        tokens.push(existing)
    } else {
      tokens.push(hit)
      remote.add(hit)
    }
  }
  return { tokens, remote }
}
