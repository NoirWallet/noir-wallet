import {
  createAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { createChainAdapters } from '../chains/chain-adapters'
import { getBitcoinNetworkConfig, getEvmNetworkConfigs } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import type { Network } from '@/types'
import {
  createBitcoinActivityHistorySource,
  createConfiguredBitcoinEsploraClient
} from '../chains/bitcoin'
import { createEvmHistoryRoutes, createConfiguredEvmRpcClient } from '../chains/evm'
import {
  BASE_ACROSS_CHAIN_ID,
  createBaseAcrossReceiptHistory
} from '../chains/evm/evm-base-across-receipts'
import { createNearActivityHistorySource } from '../chains/near'
import {
  createConfiguredSolanaRpcClient,
  createSolanaActivityHistorySource
} from '../chains/solana'

export function createConfiguredActivityHistorySources(input: {
  readonly network: Network
  readonly enabledChainFeatureFlags: readonly string[]
  readonly bitcoinCustomRpcUrl?: string
  readonly endpointSettings?: ChainEndpointSettings
}) {
  const product = createInitialProductChainRegistry(input.network)
  const chains = createAddressGatedChainRegistry(
    product,
    product
      .list()
      .filter(chain => input.enabledChainFeatureFlags.includes(chain.featureFlag))
      .map(chain => chain.featureFlag)
  )
  const registry = createChainAdapters(input.network, chains)
  const supported = new Set<string>(
    registry
      .registrations()
      .filter(({ adapter }) => adapter.supplementalHistory)
      .map(({ chain }) => chain.id)
  )
  const bitcoinNetwork = getBitcoinNetworkConfig(input.network)
  const evmNetworks = getEvmNetworkConfigs(input.network).filter(config =>
    supported.has(config.chainId)
  )
  const base = evmNetworks.find(network => network.chainId === BASE_ACROSS_CHAIN_ID)
  const solanaNetwork = resolveSolanaRuntimeNetworkConfig(input.network, input.endpointSettings)
  const nearNetwork = resolveNearRuntimeNetworkConfig(input.network, input.endpointSettings)

  return Object.freeze({
    registry,
    bitcoinNetwork,
    bitcoinHistory: supported.has(bitcoinNetwork.chainId)
      ? createBitcoinActivityHistorySource({
          chainId: bitcoinNetwork.chainId,
          assetId: `${bitcoinNetwork.chainId}/slip44:0`,
          requiredConfirmations: bitcoinNetwork.requiredConfirmations,
          rpc: createConfiguredBitcoinEsploraClient(input.network, input.bitcoinCustomRpcUrl)
        })
      : undefined,
    evmHistory: createEvmHistoryRoutes(evmNetworks),
    baseAcrossHistory: base
      ? createBaseAcrossReceiptHistory({
          nativeAssetId: `${base.chainId}/slip44:${base.nativeCurrency.slip44Reference}`,
          rpc: createConfiguredEvmRpcClient(input.network, base)
        })
      : undefined,
    solanaNetwork,
    solanaHistory: supported.has(solanaNetwork.chainId)
      ? createSolanaActivityHistorySource({
          chainId: solanaNetwork.chainId,
          rpc: createConfiguredSolanaRpcClient({
            chainId: solanaNetwork.chainId,
            rpcUrl: solanaNetwork.rpcUrl
          })
        })
      : undefined,
    nearNetwork,
    nearHistory:
      supported.has(nearNetwork.chainId) && input.network === 'mainnet'
        ? createNearActivityHistorySource({ chainId: nearNetwork.chainId })
        : undefined
  })
}
