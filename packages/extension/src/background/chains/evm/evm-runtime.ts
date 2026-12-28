import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { networkSwitchEvmPending } from '../../bootstrap/context'
import { evmFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { handleEvmDAppNetworkRequest } from '../../dapp/dapp-network'
import { dappManager } from '../../dapp/dapp-runtime'
import { createBackgroundEvmDAppHandler } from '../../dapp/evm/evm-dapp'
import { EvmDAppOriginRuntime } from '../../dapp/evm/evm-dapp-origin-runtime'
import { initializeEvmSiteNetworks } from '../../dapp/wallet-dapp-evm-networks'
import { evmTransferHandlers } from '../../messaging/handlers/transfers/evm'
import { requireCurrentPrivateSwapQuote } from '../../swap/swap-runtime'
import type { FamilyRuntime, RuntimeContext } from '../runtime-bindings'
import {
  BackgroundEvmTransactionMonitor,
  EVM_TRANSACTION_MONITOR_ALARM
} from './evm-transaction-monitor'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability
} from './evm-transfer'

export const evmRuntime: FamilyRuntime<'evm'> = {
  enabled: evmFeatureRuntimePolicy.newOperationsEnabled,
  handlers: evmTransferHandlers,
  controller: () => backgroundState.evmTransferRouter,
  invalidationOrder: 0,
  pending: { store: networkSwitchEvmPending, label: CHAIN_FAMILY_POLICY.evm.label },
  supportsSwap: (apiChainId, catalog) =>
    catalog.some(network => network.chainId === `eip155:${apiChainId}`),
  prepare: async ({ catalog, activeEvm }) => {
    const previous = backgroundState.evmDAppHandler?.getCaip2ChainId()
    await initializeEvmSiteNetworks(
      dappManager,
      previous && catalog.some(network => network.chainId === previous)
        ? previous
        : activeEvm.chainId
    )
  },
  dispose: () => {
    backgroundState.currentDAppEvmRuntimeGeneration = crypto.randomUUID()
    backgroundState.evmDAppHandler?.deactivate()
    backgroundState.evmDAppOrigins?.deactivate()
  },
  monitor: {
    phase: 'reload',
    alarm: EVM_TRANSACTION_MONITOR_ALARM,
    current: () => backgroundState.evmTransactionMonitor,
    onError: error => console.warn('[EVM Transaction Monitor] Poll failed:', error),
    configure: ({ catalog }) => {
      backgroundState.evmTransactionMonitor = new BackgroundEvmTransactionMonitor(catalog)
    }
  },
  mount: ({ catalog, activeEvm, userAssets, updateSettings }) => {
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
    backgroundState.evmTransferController = runtime?.activeController ?? null
    backgroundState.evmTransferRouter = runtime?.router ?? null
    return () => {
      const handleNetworkRequest = handleEvmDAppNetworkRequest.bind(null, updateSettings)
      const createHandler = (
        network: RuntimeContext['activeEvm'],
        controller: typeof backgroundState.evmTransferController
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
      backgroundState.evmDAppHandler = createHandler(
        activeEvm,
        backgroundState.evmTransferController
      )
      backgroundState.evmDAppOrigins = new EvmDAppOriginRuntime({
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
      return {
        evm: backgroundState.evmDAppHandler,
        getActiveEvmChainId: async origin =>
          (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId()
      }
    }
  }
}
