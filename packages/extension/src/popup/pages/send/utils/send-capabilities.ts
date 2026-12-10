import { createCrossChainSendCapabilities } from '@/popup/services/cross-chain-send-assets'

export const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)
