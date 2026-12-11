import {
  findBuiltinEvmNetworkConfig,
  getEvmNetworkConfig,
  type EvmNetworkConfig
} from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  parseChainId
} from '@/core/chains/registry'
import {
  createConfiguredEvmRpcClient,
  EvmPortfolioCoordinator,
  type EvmPortfolioCoordinatorOptions
} from '@/infrastructure/chains/evm'
import { createEvmBalanceRpc } from '@/services/balance/rpc-sources'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { credentialSession } from '../../wallet/session/credential-session'
import {
  IndexedDbPortfolioCacheRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'

export function createWalletEvmBalanceSources(
  networks: readonly EvmNetworkConfig[],
  options: Pick<
    EvmPortfolioCoordinatorOptions,
    'chains' | 'assets' | 'storageRepository' | 'cacheRepository' | 'canCommit'
  >
) {
  const signer = new EvmMultichainSigningClient({ credentials: credentialSession })
  return networks.flatMap(network => {
    const chainId = parseChainId(network.chainId).id
    if (!options.chains.get(chainId)) return []
    return [
      {
        chainId,
        portfolio: new EvmPortfolioCoordinator({
          ...options,
          chainId,
          ...createEvmBalanceRpc(DEFAULT_NETWORK, network, chainId),
          resolvePrivateExecutionAddress: async ({ chainAccount }) => {
            if (!(await credentialSession.hasUnlockSession())) return null
            const binding = parseEvmAccountBinding(chainAccount, chainId)
            return (
              await signer.deriveGlobalPea(chainAccount.scope.keyDomainId, binding.addressIndex)
            ).address
          }
        })
      }
    ]
  })
}

export function createBackgroundEvmPortfolioCoordinator(
  network: EvmNetworkConfig = getEvmNetworkConfig(DEFAULT_NETWORK)
): EvmPortfolioCoordinator {
  const additional = findBuiltinEvmNetworkConfig(DEFAULT_NETWORK, network.chainId) ? [] : [network]
  const chains = createInitialProductChainRegistry(DEFAULT_NETWORK, additional)
  const assets = createAssetRegistry(
    chains,
    getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK, additional)
  )
  return new EvmPortfolioCoordinator({
    storageRepository: new IndexedDbStorageV2Repository(),
    cacheRepository: new IndexedDbPortfolioCacheRepository(),
    chainId: network.chainId,
    chains,
    assets,
    rpc: createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
  })
}
