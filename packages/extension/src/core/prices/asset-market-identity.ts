import type { Network } from '@/types'
import type { AssetRegistry } from '@/core/chains/registry/asset-registry'
import {
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry/product-chain-definitions'
import { EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID, MARKET_ASSETS } from '@/config/asset-market-assets'
import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import type { MarketAssetId } from './market-asset'

export interface AssetMarketMapping {
  readonly assetId: string
  readonly marketAssetId: MarketAssetId
}

export function getAssetMarketMappings(
  network: Network,
  assets: AssetRegistry
): readonly AssetMarketMapping[] {
  const evmNetworks = getEvmNetworkConfigs(network)
  const zcashChainId = getZcashChainId(network)
  const bitcoinChainId = getBitcoinChainId(network)
  const solanaChainId = getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
  const nearChainId = getNearNetworkConfig(network).chainId
  return Object.freeze(
    assets.list().flatMap(entry => {
      const asset = entry.asset
      const evm = evmNetworks.find(candidate => candidate.chainId === asset.chainId)
      let marketAssetId: MarketAssetId | null = null
      if (
        asset.chainId === zcashChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '133'
      ) {
        marketAssetId = MARKET_ASSETS.zec
      } else if (
        evm &&
        asset.namespace === 'slip44' &&
        asset.reference === evm.nativeCurrency.slip44Reference
      ) {
        marketAssetId = EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID[evm.chainId] ?? null
      } else if (
        evm?.usdcContract &&
        asset.namespace === 'erc20' &&
        asset.reference.toLowerCase() === evm.usdcContract.toLowerCase()
      ) {
        marketAssetId = MARKET_ASSETS.usdc
      } else if (
        asset.chainId === bitcoinChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '0'
      ) {
        marketAssetId = MARKET_ASSETS.btc
      } else if (
        asset.chainId === solanaChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '501'
      ) {
        marketAssetId = MARKET_ASSETS.sol
      } else if (
        asset.chainId === nearChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '397'
      ) {
        marketAssetId = MARKET_ASSETS.near
      }
      return marketAssetId === null ? [] : [Object.freeze({ assetId: asset.id, marketAssetId })]
    })
  )
}
