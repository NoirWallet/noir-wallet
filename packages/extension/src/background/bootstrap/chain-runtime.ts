import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  type AdapterFamily
} from '@/config/multichain-feature-flags'
import { defineChainCapabilities } from '@/core/chains/chain-adapter'
import type { ChainRef } from '@/core/swap/rhea-swap-request'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { formatLogError, logger } from '@/lib/logger'
import { useWalletStore } from '@/store/wallet-store'
import {
  BackgroundBitcoinTransactionMonitor,
  BITCOIN_TRANSACTION_MONITOR_ALARM
} from '../chains/bitcoin/bitcoin-transaction-monitor'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from '../chains/bitcoin/bitcoin-transfer'
import {
  BackgroundEvmTransactionMonitor,
  EVM_TRANSACTION_MONITOR_ALARM
} from '../chains/evm/evm-transaction-monitor'
import {
  createBackgroundEvmTransferRuntime,
  hasBackgroundEvmTransferCapability
} from '../chains/evm/evm-transfer'
import {
  createBackgroundNativeTransactionMonitor,
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '../chains/native/native-transaction-monitor'
import {
  cancelNearAccessKeyWork,
  resumeNearAccessKeyWork
} from '../chains/near/near-access-key-messages'
import { resumeNearAccountCreation } from '../chains/near/near-account-messages'
import { createBackgroundNearTransferController } from '../chains/near/near-transfer'
import { createBackgroundSolanaTransferController } from '../chains/solana/solana-transfer'
import { ZCASH_TRANSACTION_MONITOR_ALARM, zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import { createBackgroundBitcoinDAppHandler } from '../dapp/bitcoin/bitcoin-dapp'
import { dappHandler } from '../dapp/dapp-handler'
import { handleEvmDAppNetworkRequest } from '../dapp/dapp-network'
import { dappManager } from '../dapp/dapp-runtime'
import { createBackgroundEvmDAppHandler } from '../dapp/evm/evm-dapp'
import { EvmDAppOriginRuntime } from '../dapp/evm/evm-dapp-origin-runtime'
import type { BackgroundMultichainSessionDAppHandlerOptions } from '../dapp/multichain-session-dapp-handler'
import { createBackgroundNearDAppHandler } from '../dapp/near/near-dapp'
import { createBackgroundSolanaDAppHandler } from '../dapp/solana/solana-dapp'
import {
  handleNearAccessKeyRuntimeMessage,
  nearAccountHandlers
} from '../messaging/handlers/near-account'
import { bitcoinTransferHandlers } from '../messaging/handlers/transfers/bitcoin'
import { evmTransferHandlers } from '../messaging/handlers/transfers/evm'
import { nearTransferHandlers } from '../messaging/handlers/transfers/near'
import { solanaTransferHandlers } from '../messaging/handlers/transfers/solana'
import type { RuntimeHandler, RuntimeHandlerMap } from '../messaging/types'
import { initializeEvmSiteNetworks } from '../dapp/wallet-dapp-evm-networks'
import { requireCurrentPrivateSwapQuote } from '../swap/swap-runtime'
import {
  networkSwitchBitcoinPending,
  networkSwitchEvmPending,
  networkSwitchNearPending,
  networkSwitchSolanaPending
} from './context'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy
} from './feature-flags'
import { backgroundState } from './runtime-state'
import { backgroundServices } from './services'

type SessionOptions = BackgroundMultichainSessionDAppHandlerOptions
type SessionBindings = Pick<
  SessionOptions,
  AdapterFamily | 'bitcoinEnabled' | 'getActiveEvmChainId' | 'solanaScope' | 'nearScope'
>
type Controller = Pick<
  NonNullable<typeof backgroundState.evmTransferRouter>,
  | 'cancelAllAwaitingApprovals'
  | 'cancelAwaitingApprovalsForScope'
  | 'cancelAwaitingApprovalsExceptScope'
>

interface RuntimeContext {
  settings: ChainEndpointSettings
  catalog: ReturnType<typeof resolveEvmNetworkCatalog>
  activeEvm: ReturnType<typeof resolveActiveEvmNetworkConfig>
  bitcoinRpcUrl: string | undefined
  userAssets: readonly AssetDefinitionInput[]
  updateSettings: Parameters<typeof handleEvmDAppNetworkRequest>[0]
}

interface FamilyRuntime<Family extends AdapterFamily = AdapterFamily> {
  readonly enabled: boolean
  readonly handlers?: RuntimeHandlerMap
  readonly accountHandlers?: RuntimeHandlerMap
  readonly routeAccountMessage?: RuntimeHandler
  readonly resume?: () => void
  readonly cancelWork?: () => void
  readonly dispose?: () => void
  readonly prepare?: (context: Pick<RuntimeContext, 'catalog' | 'activeEvm'>) => Promise<void>
  readonly controller?: () => Controller | null
  readonly invalidationOrder?: number
  readonly pending?: {
    store: { list(): Promise<readonly { phase: string }[]> }
    label: string
  }
  readonly reload?: (context: RuntimeContext, cancel: boolean) => Promise<void>
  readonly configureMonitor?: (context: RuntimeContext) => void
  readonly monitor: {
    phase: 'reload' | 'startup'
    alarm: string
    current: () => { init(): Promise<unknown>; handleAlarm(): Promise<unknown> } | null
    onError: (error: unknown) => void
  }
  readonly transferPhase?: 'beforeShield' | 'afterShield' | 'afterSwap'
  readonly dappPhase?: 'beforeTasks' | 'afterTasks'
  readonly mount: (
    context: RuntimeContext
  ) => () => Pick<SessionBindings, Family> & Partial<SessionBindings>
  readonly supportsSwap?: (apiChainId: ChainRef, catalog: RuntimeContext['catalog']) => boolean
}

const runtimes = defineChainCapabilities({
  zcash: {
    enabled: true,
    monitor: {
      phase: 'startup',
      alarm: ZCASH_TRANSACTION_MONITOR_ALARM,
      current: () => zcashTxMonitor,
      onError: console.warn
    },
    mount: () => () => ({ zcash: dappHandler })
  },
  evm: {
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
      onError: error => console.warn('[EVM Transaction Monitor] Poll failed:', error)
    },
    configureMonitor: ({ catalog }) => {
      backgroundState.evmTransactionMonitor = evmFeatureRuntimePolicy.transactionRecoveryEnabled
        ? new BackgroundEvmTransactionMonitor(catalog)
        : null
    },
    transferPhase: 'beforeShield',
    mount: ({ catalog, activeEvm, userAssets, updateSettings }) => {
      const runtime =
        evmFeatureRuntimePolicy.newOperationsEnabled &&
        hasBackgroundEvmTransferCapability(activeEvm)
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
  },
  bitcoin: {
    enabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
    handlers: bitcoinTransferHandlers,
    controller: () => backgroundState.bitcoinTransferController,
    invalidationOrder: 3,
    pending: { store: networkSwitchBitcoinPending, label: CHAIN_FAMILY_POLICY.bitcoin.label },
    monitor: {
      phase: 'reload',
      alarm: BITCOIN_TRANSACTION_MONITOR_ALARM,
      current: () => backgroundState.bitcoinTransactionMonitor,
      onError: error => {
        const { currentWalletId, currentAccountId } = useWalletStore.getState()
        logger.warn(
          `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
          currentWalletId ?? undefined,
          currentAccountId ?? undefined
        )
      }
    },
    reload: async ({ bitcoinRpcUrl }, cancel) => {
      await reloadBackgroundBitcoinRuntime(bitcoinRpcUrl, cancel)
    },
    configureMonitor: ({ bitcoinRpcUrl }) => {
      backgroundState.bitcoinTransactionMonitor =
        bitcoinFeatureRuntimePolicy.transactionRecoveryEnabled
          ? new BackgroundBitcoinTransactionMonitor(bitcoinRpcUrl)
          : null
    },
    transferPhase: 'afterShield',
    mount: ({ bitcoinRpcUrl }) => {
      backgroundState.bitcoinTransferController =
        bitcoinFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundBitcoinTransferCapability()
          ? createBackgroundBitcoinTransferController()
          : null
      return () => {
        backgroundState.bitcoinDAppHandler = createBackgroundBitcoinDAppHandler(
          backgroundState.bitcoinTransferController,
          bitcoinRpcUrl
        )
        return {
          bitcoin: backgroundState.bitcoinDAppHandler,
          bitcoinEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled
        }
      }
    }
  },
  solana: {
    enabled: areSolanaOperationsEnabled(),
    handlers: solanaTransferHandlers,
    controller: () => backgroundState.solanaTransferController,
    invalidationOrder: 2,
    pending: { store: networkSwitchSolanaPending, label: CHAIN_FAMILY_POLICY.solana.label },
    supportsSwap: () => true,
    monitor: {
      phase: 'startup',
      alarm: SOLANA_TRANSACTION_MONITOR_ALARM,
      current: () => backgroundState.solanaTransactionMonitor,
      onError: error => console.warn('[Solana Transaction Monitor] Poll failed:', error)
    },
    transferPhase: 'afterShield',
    configureMonitor: () => {
      const controller = backgroundState.solanaTransferController
      backgroundState.solanaTransactionMonitor = controller
        ? createBackgroundNativeTransactionMonitor('solana', controller)
        : null
    },
    mount: ({ settings }) => {
      const controller = areSolanaOperationsEnabled()
        ? createBackgroundSolanaTransferController(backgroundState.intentsProtocolAssets, settings)
        : null
      backgroundState.solanaTransferController = controller
      return () => {
        backgroundState.solanaDAppHandler = controller
          ? createBackgroundSolanaDAppHandler(settings)
          : null
        const scope = controller
          ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
          : undefined
        return {
          solana: backgroundState.solanaDAppHandler,
          ...(scope && {
            solanaScope: {
              chainId: scope.chainId,
              chainName: scope.displayName,
              iconChain: 'solana'
            }
          })
        }
      }
    }
  },
  near: {
    enabled: areNearOperationsEnabled(),
    handlers: nearTransferHandlers,
    accountHandlers: nearAccountHandlers,
    routeAccountMessage: handleNearAccessKeyRuntimeMessage,
    resume: () => {
      void resumeNearAccountCreation()
      void resumeNearAccessKeyWork()
    },
    cancelWork: cancelNearAccessKeyWork,
    controller: () => backgroundState.nearTransferController,
    invalidationOrder: 1,
    pending: { store: networkSwitchNearPending, label: CHAIN_FAMILY_POLICY.near.label },
    supportsSwap: () => true,
    monitor: {
      phase: 'startup',
      alarm: NEAR_TRANSACTION_MONITOR_ALARM,
      current: () => backgroundState.nearTransactionMonitor,
      onError: error => console.warn('[NEAR Transaction Monitor] Poll failed:', error)
    },
    transferPhase: 'afterSwap',
    dappPhase: 'afterTasks',
    mount: ({ settings }) => {
      const controller = areNearOperationsEnabled()
        ? createBackgroundNearTransferController(backgroundState.intentsProtocolAssets, settings)
        : null
      backgroundState.nearTransferController = controller
      backgroundState.nearTransactionMonitor = controller
        ? createBackgroundNativeTransactionMonitor('near', controller)
        : null
      return () => {
        backgroundState.nearDAppHandler = controller
          ? createBackgroundNearDAppHandler(settings)
          : null
        const scope = controller
          ? resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
          : undefined
        return {
          near: backgroundState.nearDAppHandler,
          ...(scope && {
            nearScope: { chainId: scope.chainId, chainName: scope.displayName, iconChain: 'near' }
          })
        }
      }
    }
  }
} satisfies { [Family in AdapterFamily]: FamilyRuntime<Family> })

export const chainRuntimes: { readonly [Family in AdapterFamily]: FamilyRuntime<Family> } = runtimes
export const registeredRuntimes = Object.freeze(
  ADAPTER_FAMILIES.map(family => chainRuntimes[family])
)

export function initializeChainMonitors(phase: FamilyRuntime['monitor']['phase']) {
  return registeredRuntimes.flatMap(({ monitor }) =>
    monitor.phase === phase ? [monitor.current()?.init()] : []
  )
}

export async function reloadChainRuntimes(context: RuntimeContext, cancel: boolean) {
  if (cancel) {
    for (const runtime of registeredRuntimes) {
      if (!runtime.reload) await runtime.controller?.()?.cancelAllAwaitingApprovals()
    }
  }
  for (const runtime of registeredRuntimes) {
    if (runtime.reload) await runtime.reload(context, cancel)
  }
  for (const runtime of registeredRuntimes) {
    if (runtime.monitor.phase === 'reload') runtime.configureMonitor?.(context)
  }
}

export function mountChainRuntimes(
  context: RuntimeContext,
  hooks: {
    shield: () => void
    swap: () => void
    tasks: () => void
  }
) {
  const install = new Map<(typeof registeredRuntimes)[number], () => Partial<SessionBindings>>()
  function mount(phase: FamilyRuntime['transferPhase']) {
    for (const runtime of registeredRuntimes) {
      if (runtime.transferPhase === phase) install.set(runtime, runtime.mount(context))
    }
  }
  mount(undefined)
  mount('beforeShield')
  hooks.shield()
  mount('afterShield')
  hooks.swap()
  for (const runtime of registeredRuntimes) {
    if (runtime.monitor.phase === 'startup') runtime.configureMonitor?.(context)
  }
  mount('afterSwap')
  const session: Partial<SessionBindings> = {}
  for (const [runtime, bind] of install) {
    if (runtime.dappPhase !== 'afterTasks') Object.assign(session, bind())
  }
  hooks.tasks()
  for (const [runtime, bind] of install) {
    if (runtime.dappPhase === 'afterTasks') Object.assign(session, bind())
  }
  if (ADAPTER_FAMILIES.some(family => session[family] === undefined)) {
    throw new Error('Incomplete chain session registration')
  }
  return session as SessionBindings
}
