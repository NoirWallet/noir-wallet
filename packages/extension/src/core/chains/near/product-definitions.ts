import type { Network } from '@/types'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { getNearNetworkConfig } from '@/config/networks'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'

function nearDefinition(network: Network): ChainDefinitionInput {
  const config = getNearNetworkConfig(network)
  return {
    id: config.chainId,
    family: 'near',
    network: { kind: config.network, name: config.network },
    displayName: config.displayName,
    featureFlag: NEAR_CHAIN_FEATURE_FLAG,
    capabilities: {
      address: {
        status: 'available',
        privateIdentity: 'near',
        addressSchemes: ['near'],
        derivationSchemes: ['slip10', 'imported'],
        supportsRotation: false,
        supportsChange: false
      },
      signing: {
        status: 'available',
        transactionFormats: ['borsh-v0'],
        messageFormats: ['nep413']
      },
      transaction: {
        status: 'available',
        model: 'account',
        actions: ['native-transfer', 'token-transfer', 'contract-call']
      }
    }
  }
}

export const nearProductDefinitions = {
  chains: (network: Network) => [nearDefinition(network)],
  assets: (network: Network): readonly AssetDefinitionInput[] => [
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
