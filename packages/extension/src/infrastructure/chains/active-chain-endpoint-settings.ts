import {
  DEFAULT_CHAIN_ENDPOINT_SETTINGS,
  parseChainEndpointSettings,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'

let activeChainEndpointSettings: ChainEndpointSettings = DEFAULT_CHAIN_ENDPOINT_SETTINGS

export function setActiveChainEndpointSettings(value?: unknown): ChainEndpointSettings {
  activeChainEndpointSettings = parseChainEndpointSettings(value)
  return activeChainEndpointSettings
}

export function getActiveChainEndpointSettings(): ChainEndpointSettings {
  return activeChainEndpointSettings
}
