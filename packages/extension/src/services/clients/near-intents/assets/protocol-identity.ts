import {
  getKnownEvmNetworkIdentities,
  getNearNetworkConfig,
  getRetiredEvmNetworkIdentities
} from '@/config/networks'
import { getEvmNativeProtocolAssetId } from '@/config/intents-asset-ids'
import {
  createAssetId,
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseAssetId,
  parseChainId
} from '@/core/chains/registry'
import { resolveKnownWalletAssetId } from '@/core/chains/registry/known-wallet-asset-id'
import { getIntentsProtocolAssetMappings } from '@/config/intents-asset-ids'
import type { AssetId } from '@/core/chains/domain'
import type { Network } from '@/types'
import { resolveIntentsEvmChainId } from './evm'

const byProtocolId = new Map(
  (['mainnet', 'testnet'] as const).map(network => {
    const assets = createAssetRegistry(
      createInitialProductChainRegistry(network),
      getBundledInitialProductAssetDefinitions(network)
    )
    return [
      network,
      new Map([
        ...getIntentsProtocolAssetMappings(network, assets).map(
          mapping => [mapping.protocolAssetId, mapping.assetId] as const
        ),
        ...(network === 'mainnet'
          ? getRetiredEvmNetworkIdentities(network).flatMap(identity => {
              const protocolAssetId = getEvmNativeProtocolAssetId(identity.chainId)
              return protocolAssetId
                ? [
                    [
                      protocolAssetId,
                      `${identity.chainId}/slip44:${identity.slip44Reference}`
                    ] as const
                  ]
                : []
            })
          : [])
      ])
    ] as const
  })
)
const EVM_BRIDGED_TOKEN = /^nep141:([a-z0-9]+)-(0x[0-9a-fA-F]{40})\.(?:omft|omdep)\.near$/

export function resolveRheaSwapCanonicalAssetId(
  protocolAssetId: string,
  network: Network = 'mainnet'
): AssetId | null {
  if (protocolAssetId.includes('/')) {
    return resolveKnownWalletAssetId(protocolAssetId, network)
  }
  const mapped = byProtocolId.get(network)?.get(protocolAssetId)
  if (mapped) return parseAssetId(mapped).id
  const token = EVM_BRIDGED_TOKEN.exec(protocolAssetId)
  if (network === 'mainnet' && token) {
    const chainId = resolveIntentsEvmChainId(token[1], getKnownEvmNetworkIdentities(network))
    if (chainId) return createAssetId(parseChainId(chainId).id, 'erc20', token[2].toLowerCase())
  }
  if (protocolAssetId.startsWith('nep141:')) {
    const contractId = protocolAssetId.slice('nep141:'.length)
    if (/\.(?:omft|omdep)\.near$/.test(contractId)) return null
    try {
      return createAssetId(
        parseChainId(getNearNetworkConfig(network).chainId).id,
        'nep141',
        contractId.replace(/_/g, '%5F')
      )
    } catch {
      return null
    }
  }
  return null
}
