import type { Network } from '@/types'
import { BITCOIN_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import type { AssetDefinitionInput } from '../registry/asset-registry'
import type { ChainDefinitionInput } from '../registry/chain-registry'
import { BITCOIN_CHAIN_IDS } from '../registry/chain-ids'
import { BITCOIN_ADDRESS_POLICY } from './address-policy'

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
        supportsRotation: false,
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

function bitcoinAssetDefinitions(network: Network): readonly AssetDefinitionInput[] {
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

export const bitcoinProductDefinitions = {
  chains: (network: Network) => [bitcoinDefinition(network)],
  assets: bitcoinAssetDefinitions
}
