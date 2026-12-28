import type { Network } from '@/types'
import { NETWORKS, type NetworkConfig } from '@/config/networks'
import { getZcashRpcUrlsForNetwork } from './rpc-endpoints'
import { findChainEndpointOverride } from '@/core/chains/chain-endpoint-settings'
import { getActiveChainEndpointSettings } from './active-chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from './runtime-network-mode'

export {
  DEFAULT_NETWORK,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from './runtime-network-mode'

export type MainnetProtocolFeature = 'Swap'

export function assertMainnetProtocolFeature(feature: MainnetProtocolFeature): void {
  if (DEFAULT_NETWORK !== 'mainnet') {
    throw new Error(`${feature} is only available in Mainnet Mode`)
  }
}

export const getNetworkConfig = (
  network: Network,
  settings = getActiveChainEndpointSettings()
): NetworkConfig & { lightwalletdFallbackUrls: string[] } => {
  const config = NETWORKS[network] || NETWORKS[DEFAULT_NETWORK]
  const custom = findChainEndpointOverride(settings, getZcashChainId(config.id))?.rpc
  const [rpcUrl, ...lightwalletdFallbackUrls] =
    custom?.protocol === 'zcash-lightwalletd'
      ? [custom.url]
      : getZcashRpcUrlsForNetwork(config.id, config.rpcUrl)
  return {
    ...config,
    rpcUrl,
    lightwalletdFallbackUrls,
    compactBlockCdn: custom?.protocol === 'zcash-lightwalletd' ? null : config.compactBlockCdn
  }
}

export function getZcashRpcPoolKey(config: {
  rpcUrl: string
  lightwalletdFallbackUrls?: readonly string[]
}): string {
  return JSON.stringify([config.rpcUrl, ...(config.lightwalletdFallbackUrls ?? [])])
}
