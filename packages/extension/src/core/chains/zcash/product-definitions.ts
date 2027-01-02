import type { Network } from '@/types'
import { ZCASH_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'
import { ZCASH_CHAIN_IDS } from '../registry/chain-ids'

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
        messageFormats: ['zcash-message']
      },
      transaction: {
        status: 'available',
        model: 'hybrid-utxo',
        actions: ['native-transfer', 'shield']
      }
    }
  }
}

export const zcashProductDefinitions = {
  chains: (network: Network) => [zcashDefinition(network)],
  assets: (network: Network): readonly AssetDefinitionInput[] => [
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
}
