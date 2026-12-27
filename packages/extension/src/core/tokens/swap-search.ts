import { getSolanaNetworkConfig } from '@/config/networks'
import { parseAssetDisplayMetadata } from '@/core/chains/registry'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import { RHEA_SWAP_CHAIN_CATALOG, type RheaSwapToken } from '@/core/swap/rhea-swap-request'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'

const solanaChainId = getSolanaNetworkConfig('mainnet').chainId
const searchableChains = new Map(
  RHEA_SWAP_CHAIN_CATALOG.filter(
    chain => chain.walletFamily === 'evm' || chain.walletFamily === 'solana'
  ).map(
    chain =>
      [
        chain.walletFamily === 'solana' ? solanaChainId : `eip155:${chain.apiChainId}`,
        chain
      ] as const
  )
)

export function swapSearchChainIds(blockchains: readonly string[]): string[] {
  return [...searchableChains]
    .filter(([, chain]) => blockchains.includes(chain.blockchain))
    .map(([id]) => id)
}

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

export function parseSwapSearchResults(
  value: unknown,
  chainIds: readonly string[]
): RheaSwapToken[] {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== 1 ||
    !('tokens' in value) ||
    !Array.isArray(value.tokens) ||
    value.tokens.length > 20
  ) {
    throw new Error('Invalid token search response')
  }
  const tokens = new Map<string, RheaSwapToken>()
  for (const row of value.tokens) {
    if (!row || typeof row !== 'object') continue
    const { chainId, contractAddress, assetId, symbol, name, decimals } = row
    const chain = searchableChains.get(chainId)
    if (!chain || !chainIds.includes(chainId) || typeof contractAddress !== 'string') continue
    const solana = chainId === solanaChainId
    if (
      assetId !== `${chainId}/${solana ? 'token' : 'erc20'}:${contractAddress}` ||
      tokens.has(assetId)
    )
      continue
    try {
      if (solana) parseSolanaPublicKey(contractAddress)
      else if (
        !/^0x[0-9a-f]{40}$/.test(contractAddress) ||
        /^0x(0{40}|e{40})$/.test(contractAddress)
      )
        continue
      const metadata = parseAssetDisplayMetadata({ name, symbol, decimals })
      if (isDeprecatedIntentsToken({ assetId, symbol: metadata.symbol })) continue
      tokens.set(assetId, {
        ...metadata,
        assetId,
        blockchain: chain.blockchain,
        contractAddress,
        icon: null,
        price: 0,
        priceUpdatedAt: new Date(0).toISOString(),
        rheaChainId: chain.apiChainId,
        tokenListChainId: chain.tokenListChainId,
        rheaAddress: contractAddress,
        isNative: false,
        sources: []
      })
    } catch {
      continue
    }
  }
  return [...tokens.values()]
}

export function swapContractKey(token: RheaSwapToken): string {
  const address = /^[1-9]\d*$/.test(token.rheaChainId)
    ? token.rheaAddress.toLowerCase()
    : token.rheaAddress
  return `${token.rheaChainId}:${address}`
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
