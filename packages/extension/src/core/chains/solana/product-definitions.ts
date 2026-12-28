import type { Network } from '@/types'
import { SOLANA_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { getSolanaNetworkConfig } from '@/config/networks'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'

function solanaNetwork(network: Network) {
  return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet')
}

function solanaDefinition(network: Network): ChainDefinitionInput {
  const config = solanaNetwork(network)
  return {
    id: config.chainId,
    family: 'solana',
    network: { kind: config.cluster, name: config.clusterName },
    displayName: config.displayName,
    featureFlag: SOLANA_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        addressSchemes: ['solana'],
        derivationSchemes: ['slip10', 'imported'],
        supportsRotation: false,
        supportsChange: false
      },
      signing: {
        status: 'available',
        transactionFormats: ['legacy'],
        messageFormats: ['solana-message']
      },
      transaction: {
        status: 'available',
        model: 'account',
        actions: ['native-transfer', 'token-transfer']
      }
    }
  }
}

export const solanaProductDefinitions = {
  chains: (network: Network) => [solanaDefinition(network)],
  assets: (network: Network): readonly AssetDefinitionInput[] => [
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
}
