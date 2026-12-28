import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { decodePersistedChainEndpointSettings } from '@/infrastructure/persistence/wallet-settings-storage'

export function resolvePersistedEvmNetworkChainIds(rawSettings: unknown): readonly string[] {
  const chainIds = (['mainnet', 'testnet'] as const).flatMap(network =>
    resolveEvmNetworkCatalog(
      network,
      decodePersistedChainEndpointSettings(rawSettings, network)
    ).map(config => config.chainId)
  )
  return Object.freeze([...new Set(chainIds)].sort())
}
