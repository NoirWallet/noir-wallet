import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'

export const backgroundOperations = {
  updateChainEndpointSettings: undefined as unknown as (
    update: () => Promise<ChainEndpointSettings>
  ) => Promise<ChainEndpointSettings>,
  synchronizeCurrentSoftwareWalletNetworkMetadata: undefined as unknown as () => Promise<void>
}
