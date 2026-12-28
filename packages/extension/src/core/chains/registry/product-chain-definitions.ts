import type { Network } from '@/types'
import {
  ADAPTER_FAMILIES,
  type AdapterFamily,
  CHAIN_FAMILY_POLICY,
  BITCOIN_CHAIN_FEATURE_FLAG,
  EVM_CHAIN_FEATURE_FLAG,
  NEAR_CHAIN_FEATURE_FLAG,
  SOLANA_CHAIN_FEATURE_FLAG,
  ZCASH_CHAIN_FEATURE_FLAG
} from '@/config/multichain-feature-flags'
import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getNearNetworkConfigs,
  getSolanaNetworkConfig,
  getSolanaNetworkConfigs,
  type EvmNetworkConfig,
  type NearNetworkConfig,
  type SolanaNetworkConfig
} from '@/config/networks'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin'
import type { AssetDefinitionInput } from './asset-registry'
import type { ChainDefinitionInput } from './chain-registry'
import { createChainRegistry, type ChainRegistry } from './chain-registry'
import { BITCOIN_CHAIN_IDS, ZCASH_CHAIN_IDS } from './chain-ids'

function zcashDefinition(network: Network): ChainDefinitionInput {
  return {
    id: ZCASH_CHAIN_IDS[network],
    family: 'zcash',
    network: { kind: network, name: network },
    displayName: network === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
    featureFlag: ZCASH_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        addressSchemes: ['zcash-full-unified', 'zcash-shielded-unified', 'zcash-transparent-p2pkh'],
        derivationSchemes: ['zip32-unified'],
        supportsRotation: true,
        supportsChange: false
      },
      signing: {
        status: 'available',
        transactionFormats: ['v5'],
        messageFormats: []
      },
      transaction: {
        status: 'available',
        model: 'hybrid-utxo',
        actions: ['native-transfer', 'shield']
      }
    }
  }
}

export function getEvmChainDefinition(config: EvmNetworkConfig): ChainDefinitionInput {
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

function bitcoinDefinition(network: Network): ChainDefinitionInput {
  const addressTargets = BITCOIN_ADDRESS_POLICY.importDiscovery
  return {
    id: BITCOIN_CHAIN_IDS[network],
    family: 'bitcoin',
    network: { kind: network, name: network },
    displayName: network === 'mainnet' ? 'Bitcoin' : 'Bitcoin Testnet',
    featureFlag: BITCOIN_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        addressSchemes: addressTargets.map(target => target.addressScheme),
        derivationSchemes: [...addressTargets.map(target => target.derivationScheme), 'imported'],
        supportsRotation: true,
        supportsChange: true
      },
      signing: {
        status: 'available',
        transactionFormats: ['psbt-v0'],
        messageFormats: ['bip322']
      },
      transaction: {
        status: 'available',
        model: 'utxo',
        actions: ['native-transfer']
      }
    }
  }
}

export function getSolanaWaitingChainDefinition(config: SolanaNetworkConfig): ChainDefinitionInput {
  return {
    id: config.chainId,
    family: 'solana',
    network: { kind: config.cluster, name: config.clusterName },
    displayName: config.displayName,
    featureFlag: SOLANA_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'waiting',
        addressSchemes: [],
        derivationSchemes: [],
        supportsRotation: false,
        supportsChange: false
      },
      signing: { status: 'waiting', transactionFormats: [], messageFormats: [] },
      transaction: { status: 'waiting', model: 'account', actions: [] }
    }
  }
}

export function getSolanaWaitingChainDefinitions(): readonly ChainDefinitionInput[] {
  return Object.freeze(getSolanaNetworkConfigs().map(getSolanaWaitingChainDefinition))
}

export function getSolanaBetaChainDefinition(config: SolanaNetworkConfig): ChainDefinitionInput {
  return {
    ...getSolanaWaitingChainDefinition(config),
    capabilities: {
      address: {
        status: 'available',
        addressSchemes: ['solana'],
        derivationSchemes: ['slip10', 'imported'],
        supportsRotation: false,
        supportsChange: false
      },
      signing: { status: 'available', transactionFormats: ['legacy'], messageFormats: [] },
      transaction: {
        status: 'available',
        model: 'account',
        actions: ['native-transfer', 'token-transfer']
      }
    }
  }
}

export function getNearWaitingChainDefinition(config: NearNetworkConfig): ChainDefinitionInput {
  return {
    id: config.chainId,
    family: 'near',
    network: { kind: config.network, name: config.network },
    displayName: config.displayName,
    featureFlag: NEAR_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'waiting',
        addressSchemes: [],
        derivationSchemes: [],
        supportsRotation: false,
        supportsChange: false
      },
      signing: { status: 'waiting', transactionFormats: [], messageFormats: [] },
      transaction: { status: 'waiting', model: 'account', actions: [] }
    }
  }
}

export function getNearWaitingChainDefinitions(): readonly ChainDefinitionInput[] {
  return Object.freeze(getNearNetworkConfigs().map(getNearWaitingChainDefinition))
}

export function getNearBetaChainDefinition(config: NearNetworkConfig): ChainDefinitionInput {
  return {
    ...getNearWaitingChainDefinition(config),
    capabilities: {
      address: {
        status: 'available',
        privateIdentity: 'near',
        addressSchemes: ['near'],
        derivationSchemes: ['slip10', 'imported'],
        supportsRotation: false,
        supportsChange: false
      },
      signing: { status: 'available', transactionFormats: ['borsh-v0'], messageFormats: [] },
      transaction: {
        status: 'available',
        model: 'account',
        actions: ['native-transfer', 'token-transfer', 'contract-call']
      }
    }
  }
}

export function getEvmBitcoinChainDefinitions(network: Network): readonly ChainDefinitionInput[] {
  return Object.freeze([
    ...getEvmNetworkConfigs(network).map(getEvmChainDefinition),
    bitcoinDefinition(network)
  ])
}

export function getInitialProductChainDefinitions(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): readonly ChainDefinitionInput[] {
  return Object.freeze(
    ADAPTER_FAMILIES.flatMap(family => {
      const chains = productFamilies[family].chains(network, additionalEvmNetworks)
      if (
        chains.some(
          chain => chain.family !== family || chain.featureFlag !== CHAIN_FAMILY_POLICY[family].flag
        )
      )
        throw new Error('Inconsistent product chain registration')
      return chains
    })
  )
}

export function createEvmBitcoinChainRegistry(network: Network): ChainRegistry {
  return createChainRegistry(getEvmBitcoinChainDefinitions(network))
}

export function createInitialProductChainRegistry(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): ChainRegistry {
  return createChainRegistry(getInitialProductChainDefinitions(network, additionalEvmNetworks))
}

/** Built-in EVM chains are already in the product registry. Passing them again duplicates eip155:1. */
export function selectAdditionalEvmNetworks(
  network: Network,
  evmNetworks: readonly EvmNetworkConfig[]
): readonly EvmNetworkConfig[] {
  const seen = new Set(getEvmNetworkConfigs(network).map(item => item.chainId))
  const additional: EvmNetworkConfig[] = []
  for (const item of evmNetworks) {
    if (seen.has(item.chainId)) continue
    seen.add(item.chainId)
    additional.push(item)
  }
  return Object.freeze(additional)
}

export function getZcashChainId(network: Network): string {
  return ZCASH_CHAIN_IDS[network]
}

export function getBitcoinChainId(network: Network): string {
  return BITCOIN_CHAIN_IDS[network]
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

const starterEvmAssets = getBundledEvmAssetDefinitions('mainnet')
export const MAINNET_STARTER_PORTFOLIO_ASSET_IDS = Object.freeze([
  `${ZCASH_CHAIN_IDS.mainnet}/slip44:133`,
  ...[
    ['eip155:56', 'BNB'],
    ['eip155:1', 'ETH'],
    ['eip155:56', 'USDC'],
    ['eip155:56', 'USDT'],
    ['eip155:1', 'USDC'],
    ['eip155:1', 'USDT'],
    ['eip155:42161', 'ETH'],
    ['eip155:8453', 'ETH'],
    ['eip155:137', 'WETH']
  ].map(([chainId, symbol]) => {
    const asset = starterEvmAssets.find(
      item => item.chainId === chainId && item.metadata.symbol === symbol
    )
    if (!asset) throw new Error(`Unknown starter portfolio asset: ${chainId} ${symbol}`)
    return `${asset.chainId}/${asset.namespace}:${asset.reference.toLowerCase()}`
  })
])

export function getBundledBitcoinAssetDefinitions(
  network: Network
): readonly AssetDefinitionInput[] {
  return Object.freeze([
    {
      chainId: BITCOIN_CHAIN_IDS[network],
      namespace: 'slip44',
      reference: '0',
      kind: 'native',
      metadata: {
        name: 'Bitcoin',
        symbol: 'BTC',
        decimals: 8
      },
      source: 'bundled',
      verification: 'trusted'
    }
  ])
}

interface ProductFamily {
  chains(
    network: Network,
    additionalEvmNetworks: readonly EvmNetworkConfig[]
  ): readonly ChainDefinitionInput[]
  assets(
    network: Network,
    additionalEvmNetworks: readonly EvmNetworkConfig[]
  ): readonly AssetDefinitionInput[]
}

function solanaNetwork(network: Network) {
  return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet')
}

const productFamilies: Record<AdapterFamily, ProductFamily> = {
  zcash: {
    chains: network => [zcashDefinition(network)],
    assets: network => [
      {
        chainId: ZCASH_CHAIN_IDS[network],
        namespace: 'slip44',
        reference: '133',
        kind: 'native',
        metadata: {
          name: 'Zcash',
          symbol: 'ZEC',
          decimals: 8
        },
        source: 'bundled',
        verification: 'trusted'
      }
    ]
  },
  evm: {
    chains: (network, extra) =>
      [...getEvmNetworkConfigs(network), ...extra].map(getEvmChainDefinition),
    assets: (network, extra) => [
      ...getBundledEvmAssetDefinitions(network),
      ...extra.flatMap(getEvmAssetDefinitions)
    ]
  },
  bitcoin: {
    chains: network => [bitcoinDefinition(network)],
    assets: getBundledBitcoinAssetDefinitions
  },
  solana: {
    chains: network => [getSolanaBetaChainDefinition(solanaNetwork(network))],
    assets: network => [
      {
        chainId: solanaNetwork(network).chainId,
        namespace: 'slip44',
        reference: '501',
        kind: 'native',
        metadata: {
          name: 'Solana',
          symbol: 'SOL',
          decimals: 9
        },
        source: 'bundled',
        verification: 'trusted'
      }
    ]
  },
  near: {
    chains: network => [getNearBetaChainDefinition(getNearNetworkConfig(network))],
    assets: network => [
      {
        chainId: getNearNetworkConfig(network).chainId,
        namespace: 'slip44',
        reference: '397',
        kind: 'native',
        metadata: {
          name: 'NEAR',
          symbol: 'NEAR',
          decimals: 24
        },
        source: 'bundled',
        verification: 'trusted'
      },
      ...(network === 'mainnet'
        ? [
            {
              chainId: 'near:mainnet',
              namespace: 'nep141',
              reference: 'wrap.near',
              kind: 'token' as const,
              metadata: {
                name: 'Wrapped NEAR',
                symbol: 'wNEAR',
                decimals: 24
              },
              source: 'bundled' as const,
              verification: 'trusted' as const
            }
          ]
        : [])
    ]
  }
}

export function getBundledInitialProductAssetDefinitions(
  network: Network,
  additionalEvmNetworks: readonly EvmNetworkConfig[] = []
): readonly AssetDefinitionInput[] {
  return Object.freeze(
    ADAPTER_FAMILIES.flatMap(family =>
      productFamilies[family].assets(network, additionalEvmNetworks)
    )
  )
}
