import type { Network } from '@/types'
import { getBundledEvmAssetDefinitions } from '@/core/chains/registry/product-chain-definitions'

export function bundledTrustedErc20Metadata(
  network: Network,
  chainId: string | undefined
): readonly {
  readonly contractAddress: string
  readonly symbol: string
  readonly decimals: number
}[] {
  if (!chainId) return []
  return getBundledEvmAssetDefinitions(network)
    .filter(
      asset =>
        asset.chainId === chainId && asset.namespace === 'erc20' && asset.verification === 'trusted'
    )
    .map(asset => ({
      contractAddress: asset.reference,
      symbol: asset.metadata.symbol,
      decimals: asset.metadata.decimals
    }))
}
