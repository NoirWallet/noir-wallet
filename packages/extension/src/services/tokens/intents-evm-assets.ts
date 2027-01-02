import type { EvmNetworkIdentity } from '@/config/networks'
import { resolveSwapTokenIconUrl, type SwapToken } from '@/core/chains/swap-token-catalog'
import { getNetworkAliasIndex, isDeprecatedIntentsToken } from '@/core/chains/intents-assets'

export interface IntentsEvmAsset {
  readonly protocolAssetId: string
  readonly assetId: string
  readonly chainId: string
  readonly contractAddress: `0x${string}`
  readonly blockchain: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
}

export function resolveIntentsEvmAssets(
  tokens: readonly SwapToken[],
  networks: readonly EvmNetworkIdentity[]
): readonly IntentsEvmAsset[] {
  const networkByAlias = getNetworkAliasIndex(networks)

  const resolved = new Map<string, IntentsEvmAsset>()
  for (const token of tokens) {
    if (isDeprecatedIntentsToken(token)) continue
    const iconUrl = resolveSwapTokenIconUrl(token)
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
