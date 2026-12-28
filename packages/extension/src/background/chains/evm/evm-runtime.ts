import { evmState } from './runtime-state'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { ChromeSessionEvmPendingTransferStore } from '@/infrastructure/chains/evm'
import { evmFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { dispatchDAppChainRequest, handleEvmDAppNetworkRequest } from '../../dapp/dapp-network'
import { dappManager } from '../../dapp/dapp-runtime'
import { createDAppSessionScope, EVM_SESSION_METHODS } from '../../dapp/dapp-session-capabilities'
import { createBackgroundEvmDAppHandler } from '../../dapp/evm/evm-dapp'
import { EvmDAppOriginRuntime } from '../../dapp/evm/evm-dapp-origin-runtime'
import { initializeEvmSiteNetworks } from '../../dapp/wallet-dapp-evm-networks'
import { evmTransferHandlers } from '../../messaging/handlers/transfers/evm'
import { requireCurrentPrivateSwapQuote } from '../../swap/swap-runtime'
import type { FamilyRuntime } from '../runtime-bindings'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createBackgroundEvmPortfolioCoordinator } from '../../portfolio/evm-portfolio'
import {
  BackgroundEvmTransactionMonitor,
  EVM_TRANSACTION_MONITOR_ALARM
} from './evm-transaction-monitor'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability
} from './evm-transfer'

export const evmRuntime: FamilyRuntime = {
  enabled: evmFeatureRuntimePolicy.newOperationsEnabled,
  handlers: evmTransferHandlers,
  controller: () => evmState.router,
  invalidationOrder: 0,
  pending: {
    store: new ChromeSessionEvmPendingTransferStore(),
    label: CHAIN_FAMILY_POLICY.evm.label
  },
  swapFilter: settings => {
    const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
    return apiChainId => catalog.some(network => network.chainId === `eip155:${apiChainId}`)
  },
  prepare: async settings => {
    const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
    const activeEvm = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
    const previous = evmState.dapp?.getCaip2ChainId()
    await initializeEvmSiteNetworks(
      dappManager,
      previous && catalog.some(network => network.chainId === previous)
        ? previous
        : activeEvm.chainId
    )
  },
  dispose: () => {
    evmState.generation = crypto.randomUUID()
    evmState.dapp?.deactivate()
    evmState.origins?.deactivate()
  },
  monitor: {
    phase: 'reload',
    fastRecheck: true,
    alarm: EVM_TRANSACTION_MONITOR_ALARM,
    current: () => evmState.monitor,
    onError: error => console.warn('[EVM Transaction Monitor] Poll failed:', error),
    configure: ({ settings }) => {
      evmState.monitor = new BackgroundEvmTransactionMonitor(
        resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
      )
      evmState.portfolioConformanceCoordinator = __MULTICHAIN_CONFORMANCE_RPC_ENABLED__
        ? createBackgroundEvmPortfolioCoordinator(
            resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
          )
        : null
    }
  },
  mount: ({ settings, userAssets, updateSettings }) => {
    const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
    const activeEvm = resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings)
    const runtime =
      evmFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundEvmTransferCapability(activeEvm)
        ? createBackgroundEvmTransferRuntime(
            catalog,
            activeEvm,
            userAssets,
            requireCurrentPrivateSwapQuote,
            async graph => {
              if (!graph.root.intent?.shield) return
              const coordinator = backgroundState.confidentialFundingCoordinator
              if (!coordinator) throw new Error('Shield funding is unavailable')
              await coordinator.assertSpeedUpAllowed(graph)
            }
          )
        : null
    evmState.router = runtime?.router ?? null
    return () => {
      const handleNetworkRequest = handleEvmDAppNetworkRequest.bind(null, updateSettings)
      const createHandler = (
        network: typeof activeEvm,
        controller: ReturnType<typeof createBackgroundEvmTransferRuntime>['activeController']
      ) =>
        createBackgroundEvmDAppHandler(
          controller,
          network,
          handleNetworkRequest,
          backgroundServices.rheaSwapSessions && backgroundState.swapActions
            ? {
                service: backgroundServices.rheaSwapSessions,
                signatureCoordinator: backgroundState.swapActions.order
              }
            : undefined
        )
      const handler = createHandler(activeEvm, runtime?.activeController ?? null)
      evmState.dapp = handler
      evmState.origins = new EvmDAppOriginRuntime({
        readChainId: async origin =>
          (await dappManager.getEvmNetworkState(origin))?.activeChainId ?? activeEvm.chainId,
        readReconnectChainId: async origin => {
          const preferred = await dappManager.getEvmReconnectChainId(origin)
          if (!preferred || !catalog.some(network => network.chainId === preferred))
            return undefined
          const active = await backgroundState.accountNetworksCoordinator.readActiveAccount()
          return active?.chainIds.includes(preferred) ? preferred : undefined
        },
        createHandler: chainId => {
          const network = catalog.find(item => item.chainId === chainId)
          if (!network)
            throw new Eip1193ProviderError(4902, 'The site network is no longer configured.')
          return createHandler(network, runtime?.controllers.get(chainId) ?? null)
        }
      })
      return catalog.map(network =>
        createDAppSessionScope(
          {
            family: 'evm',
            chainId: network.chainId,
            chainName: network.displayName,
            iconChain: network.iconChain,
            methods: EVM_SESSION_METHODS,
            getActiveChainId: async origin =>
              (await evmState.origins.get(origin)).getCaip2ChainId(),
            invoke: dispatchDAppChainRequest.bind(null, 'evm')
          },
          handler
        )
      )
    }
  }
}
