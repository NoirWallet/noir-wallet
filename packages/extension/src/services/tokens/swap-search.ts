import { getSolanaNetworkConfig } from '@/config/networks'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import { parseAssetDisplayMetadata, parseAssetId } from '@/core/chains/registry'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'
import type { RheaSwapToken } from '@/services/swap/rhea/rhea-swap-model'
import { waitForSharedPromise } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import { verifySolanaMint } from './solana-mint'
import { inspectTokenAddress } from './token-address-discovery'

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
