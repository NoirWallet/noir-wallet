import type { EvmNetworkIdentity } from '@/config/networks'
import type { IntentsEvmAsset, NearIntentsToken } from '../types'
import { resolveTokenIconUrl } from '../token'
import { isDeprecatedIntentsToken } from '@/config/intents-asset-policy'

const BLOCKCHAIN_ALIASES = new Map<string, readonly string[]>([
  ['eip155:1', ['eth', 'ethereum']],
  ['eip155:10', ['op', 'optimism']],
  ['eip155:56', ['bsc', 'bnb']],
  ['eip155:100', ['gnosis', 'xdai']],
  ['eip155:137', ['pol', 'polygon']],
  ['eip155:143', ['monad']],
  ['eip155:196', ['xlayer']],
  ['eip155:8453', ['base']],
  ['eip155:9745', ['plasma']],
  ['eip155:42161', ['arb', 'arbitrum']],
  ['eip155:43114', ['avax', 'avalanche']],
  ['eip155:80094', ['bera', 'berachain']]
])

function getNetworkAliases(network: EvmNetworkIdentity): readonly string[] {
  return Object.freeze(
    [
      ...(BLOCKCHAIN_ALIASES.get(network.chainId) ?? []),
      network.iconChain,
      network.networkName,
      network.displayName.replace(/[\s_-]+/g, '')
    ].map(alias => alias.trim().toLowerCase())
  )
}

// Network configurations are immutable. Reuse their alias index when resolving
// a catalog instead of rebuilding every network's aliases for every token.
const networkAliasIndexes = new WeakMap<
  readonly EvmNetworkIdentity[],
  ReadonlyMap<string, EvmNetworkIdentity>
>()

function getNetworkAliasIndex(networks: readonly EvmNetworkIdentity[]) {
  const cached = networkAliasIndexes.get(networks)
  if (cached) return cached
  const index = new Map<string, EvmNetworkIdentity>()
  for (const network of networks) {
    for (const alias of getNetworkAliases(network)) index.set(alias, network)
  }
  networkAliasIndexes.set(networks, index)
  return index
}

export function resolveIntentsEvmChainId(
  blockchain: string,
  networks: readonly EvmNetworkIdentity[]
): string | null {
  const normalized = blockchain.trim().toLowerCase()
  return getNetworkAliasIndex(networks).get(normalized)?.chainId ?? null
}

export function resolveIntentsEvmAssets(
  tokens: readonly NearIntentsToken[],
  networks: readonly EvmNetworkIdentity[]
): readonly IntentsEvmAsset[] {
  const networkByAlias = getNetworkAliasIndex(networks)

  const resolved = new Map<string, IntentsEvmAsset>()
  for (const token of tokens) {
    if (isDeprecatedIntentsToken(token)) continue
    const iconUrl = resolveTokenIconUrl(token)
    const network = networkByAlias.get(token.blockchain.trim().toLowerCase())
    if (
      !network ||
      !token.contractAddress ||
      !/^0x[0-9a-fA-F]{40}$/.test(token.contractAddress) ||
      /^0x0{40}$/i.test(token.contractAddress)
    ) {
      continue
    }
    const contractAddress = token.contractAddress.toLowerCase() as `0x${string}`
    const assetId = `${network.chainId}/erc20:${contractAddress}`
    if (resolved.has(assetId)) continue
    resolved.set(
      assetId,
      Object.freeze({
        protocolAssetId: token.assetId,
        assetId,
        chainId: network.chainId,
        contractAddress,
        blockchain: token.blockchain,
        symbol: token.symbol,
        decimals: token.decimals,
        ...(iconUrl ? { iconUrl } : {})
      })
    )
  }
  return Object.freeze([...resolved.values()])
}
