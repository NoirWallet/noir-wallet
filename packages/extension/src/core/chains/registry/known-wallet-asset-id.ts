import { getRetiredEvmNetworkIdentities } from '@/config/networks'
import type { AssetId } from '@/core/chains/domain'
import type { Network } from '@/types'
import { parseAssetId } from './asset-id'
import { getInitialProductChainDefinitions } from './product-chain-definitions'

function getKnownChainIds(network: Network): ReadonlySet<string> {
  return new Set([
    ...getInitialProductChainDefinitions(network).map(chain => chain.id),
    ...getRetiredEvmNetworkIdentities(network).map(chain => chain.chainId)
  ])
}

const knownChainIdsByNetwork = {
  mainnet: getKnownChainIds('mainnet'),
  testnet: getKnownChainIds('testnet')
}

export function resolveKnownWalletAssetId(value: string, network: Network): AssetId | null {
  try {
    const asset = parseAssetId(value)
    return knownChainIdsByNetwork[network].has(asset.chainId) ? asset.id : null
  } catch {
    return null
  }
}
