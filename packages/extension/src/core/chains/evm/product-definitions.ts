import type { Network } from '@/types'
import { EVM_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { getEvmNetworkConfigs, type EvmNetworkConfig } from '@/config/networks'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'

function getEvmChainDefinition(config: EvmNetworkConfig): ChainDefinitionInput {
  return {
    id: config.chainId,
    family: 'evm',
    network: { kind: config.networkMode, name: config.networkName },
    displayName: config.displayName,
    featureFlag: EVM_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        privateIdentity: 'evm',
        addressSchemes: ['evm'],
        derivationSchemes: ['bip44', 'imported'],
        supportsRotation: false,
        supportsChange: false
      },
      signing: {
        status: 'available',
        transactionFormats: ['legacy', 'eip2930', 'eip1559'],
        messageFormats: ['eip191', 'eip712']
      },
      transaction: {
        status: 'available',
        model: 'account',
        actions: ['native-transfer', 'token-transfer']
      }
    }
  }
}

export function getEvmAssetDefinitions(config: EvmNetworkConfig): readonly AssetDefinitionInput[] {
  return Object.freeze([
    Object.freeze({
      chainId: config.chainId,
      namespace: 'slip44',
      reference: config.nativeCurrency.slip44Reference,
      kind: 'native',
      metadata: {
        name: config.nativeCurrency.name,
        symbol: config.nativeCurrency.symbol,
        decimals: config.nativeCurrency.decimals
      },
      source: 'bundled',
      verification: 'trusted'
    }),
    ...(config.usdcContract
      ? [
          Object.freeze({
            chainId: config.chainId,
            namespace: 'erc20',
            reference: config.usdcContract,
            kind: 'token' as const,
            metadata: { name: 'USD Coin', symbol: 'USDC', decimals: 6 },
            source: 'bundled' as const,
            verification: 'trusted' as const
          })
        ]
      : []),
    ...(config.bundledErc20Assets ?? []).map(({ contract, ...metadata }) =>
      Object.freeze({
        chainId: config.chainId,
        namespace: 'erc20',
        reference: contract,
        kind: 'token' as const,
        metadata,
        source: 'bundled' as const,
        verification: 'trusted' as const
      })
    )
  ])
}

export function getBundledEvmAssetDefinitions(network: Network): readonly AssetDefinitionInput[] {
  return Object.freeze(getEvmNetworkConfigs(network).flatMap(getEvmAssetDefinitions))
}

export const evmProductDefinitions = {
  chains: (network: Network, extra: readonly EvmNetworkConfig[]) =>
    [...getEvmNetworkConfigs(network), ...extra].map(getEvmChainDefinition),
  assets: (network: Network, extra: readonly EvmNetworkConfig[]) => [
    ...getBundledEvmAssetDefinitions(network),
    ...extra.flatMap(getEvmAssetDefinitions)
  ]
}
