import type { EvmNetworkConfig } from '@/config/networks'
import { isNonZeroEvmHex } from '../address'
import type { Network } from '@/types'
import type { IntentsManagedAsset, NearIntentsToken } from '../types'
import { isDeprecatedIntentsToken } from './deprecated'
import { resolveIntentsEvmAssets } from './evm'
import { createIntentsWalletAssetCatalog, resolveIntentsWalletAsset } from './wallet'

type ManagedSwapToken = NearIntentsToken & {
  readonly isNative: boolean
  readonly isDisplaySeed?: true
  readonly sources: readonly string[]
  readonly rheaChainId: string
  readonly rheaAddress: string
}

export function resolveSwapTokenAssetIds(
  tokens: readonly ManagedSwapToken[],
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): ReadonlySet<string> {
  if (network !== 'mainnet') return new Set()
  const chains = new Set<string>(evmNetworks.map(chain => chain.chainId))
  const assetIds = new Set<string>()
  for (const token of tokens) {
    if (
      token.isNative ||
      token.isDisplaySeed ||
      token.sources.length === 0 ||
      isDeprecatedIntentsToken(token)
    )
      continue
    if (/^[1-9]\d*$/.test(token.rheaChainId)) {
      const chainId = `eip155:${token.rheaChainId}`
      const address = token.rheaAddress.toLowerCase()
      if (!chains.has(chainId) || !isNonZeroEvmHex(address)) continue
      if (token.contractAddress && token.contractAddress.toLowerCase() !== address) continue
      assetIds.add(`${chainId}/erc20:${address}`)
    } else if (
      (token.rheaChainId === 'solana' && token.blockchain === 'sol') ||
      (token.rheaChainId === 'near' && token.blockchain === 'near')
    ) {
      if (token.contractAddress && token.contractAddress !== token.rheaAddress) continue
      const asset = resolveIntentsWalletAsset(
        { ...token, contractAddress: token.rheaAddress },
        network
      )
      if (asset?.kind === 'token') assetIds.add(asset.assetId)
    }
  }
  return assetIds
}

export function resolveManagedNearIntentsAssets(
  tokens: readonly NearIntentsToken[],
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

export function resolveManagedNearIntentsAsset(
  tokens: readonly NearIntentsToken[],
  protocolAssetId: string,
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): IntentsManagedAsset | null {
  const token = tokens.find(candidate => candidate.assetId === protocolAssetId)
  if (!token) return null
  return (
    resolveManagedNearIntentsAssets([token], network, evmNetworks).find(
      asset => asset.protocolAssetId === protocolAssetId
    ) ?? null
  )
}

function normalizedManagedAssetReference(asset: IntentsManagedAsset, reference: string): string {
  const trimmed = reference.trim()
  if (asset.namespace === 'token') return trimmed
  if (asset.namespace === 'nep141') return trimmed.replace(/_/g, '%5F').toLowerCase()
  return trimmed.toLowerCase()
}

export function findManagedNearIntentsAssetByReference(
  assets: readonly IntentsManagedAsset[],
  chainId: string,
  reference: string
): IntentsManagedAsset | null {
  const trimmed = reference.trim()
  if (!trimmed) return null
  return (
    assets.find(
      asset =>
        asset.chainId === chainId &&
        normalizedManagedAssetReference(asset, asset.reference) ===
          normalizedManagedAssetReference(asset, trimmed)
    ) ?? null
  )
}
