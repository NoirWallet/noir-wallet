import type { EvmNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'

import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { createIntentsWalletAssetCatalog } from '@/services/tokens/intents-wallet-assets'

export interface IntentsManagedAsset {
  readonly protocolAssetId: string
  readonly assetId: string
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
  readonly blockchain: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
  readonly management: 'evm' | 'protocol'
}

export function resolveManagedIntentsAssets(
  tokens: readonly SwapToken[],
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): readonly IntentsManagedAsset[] {
  const assets = new Map<string, IntentsManagedAsset>()
  const walletCatalog = createIntentsWalletAssetCatalog(tokens, network)

  for (const evmAsset of resolveIntentsEvmAssets(tokens, evmNetworks)) {
    assets.set(
      evmAsset.assetId,
      Object.freeze({
        protocolAssetId: evmAsset.protocolAssetId,
        assetId: evmAsset.assetId,
        chainId: evmAsset.chainId,
        namespace: 'erc20',
        reference: evmAsset.contractAddress,
        blockchain: evmAsset.blockchain,
        symbol: evmAsset.symbol,
        decimals: evmAsset.decimals,
        ...(evmAsset.iconUrl ? { iconUrl: evmAsset.iconUrl } : {}),
        management: 'evm' as const
      })
    )
  }

  for (const walletAsset of walletCatalog.entries) {
    if (walletAsset.kind !== 'token' || assets.has(walletAsset.assetId)) continue
    assets.set(
      walletAsset.assetId,
      Object.freeze({
        protocolAssetId: walletAsset.protocolAssetId,
        assetId: walletAsset.assetId,
        chainId: walletAsset.chainId,
        namespace: walletAsset.namespace,
        reference: walletAsset.reference,
        blockchain: walletAsset.blockchain,
        symbol: walletAsset.symbol,
        decimals: walletAsset.decimals,
        ...(walletAsset.iconUrl ? { iconUrl: walletAsset.iconUrl } : {}),
        management: 'protocol' as const
      })
    )
  }

  return Object.freeze([...assets.values()])
}

export function resolveManagedIntentsAsset(
  tokens: readonly SwapToken[],
  protocolAssetId: string,
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): IntentsManagedAsset | null {
  const token = tokens.find(candidate => candidate.assetId === protocolAssetId)
  if (!token) return null
  return (
    resolveManagedIntentsAssets([token], network, evmNetworks).find(
      asset => asset.protocolAssetId === protocolAssetId
    ) ?? null
  )
}
