import { nearState } from './runtime-state'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import {
  createConfiguredNearRpcClient,
  ChromeSessionNearPendingTransferStore
} from '@/infrastructure/chains/near'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { NearTransactionMonitor } from '@/services/chains/near/near-transaction-monitor'
import { getTrustedChainAdapter } from '../index'
import { areNearOperationsEnabled } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { dispatchDAppChainRequest } from '../../dapp/dapp-network'
import { createDAppSessionScope, NEAR_SESSION_METHODS } from '../../dapp/dapp-session-capabilities'
import { createBackgroundNearDAppHandler } from '../../dapp/near/near-dapp'
import {
  handleNearAccessKeyRuntimeMessage,
  nearAccountHandlers
} from '../../messaging/handlers/near-account'
import { nearTransferHandlers } from '../../messaging/handlers/transfers/near'
import {
  createBackgroundNativeTransactionMonitor,
  NEAR_TRANSACTION_MONITOR_ALARM
} from '../native/native-transaction-monitor'
import type { FamilyRuntime } from '../runtime-bindings'
import { cancelNearAccessKeyWork, resumeNearAccessKeyWork } from './near-access-key-messages'
import { resumeNearAccountCreation } from './near-account-messages'
import { createBackgroundNearTransferController } from './near-transfer'

export const nearRuntime: FamilyRuntime = {
  enabled: areNearOperationsEnabled(),
  handlers: nearTransferHandlers,
  accountHandlers: nearAccountHandlers,
  routeAccountMessage: handleNearAccessKeyRuntimeMessage,
  resume: () => {
    void resumeNearAccountCreation()
    void resumeNearAccessKeyWork()
  },
  cancelWork: cancelNearAccessKeyWork,
  controller: () => nearState.controller,
  invalidationOrder: 1,
  pending: {
    store: new ChromeSessionNearPendingTransferStore(),
    label: CHAIN_FAMILY_POLICY.near.label
  },
  swapFilter: () => () => true,
  accountNotifications: {
    chainId: () => resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId,
    notify: origin => nearState.dapp?.notifyAccountsChanged(origin)
  },
  monitor: {
    phase: 'startup',
    fastRecheck: true,
    alarm: NEAR_TRANSACTION_MONITOR_ALARM,
    current: () => nearState.monitor,
    onError: error => console.warn('[NEAR Transaction Monitor] Poll failed:', error)
  },
  mountBefore: 'session',
  bindAfterTasks: true,
  mount: ({ settings }) => {
    const enabled = areNearOperationsEnabled()
    const controller = createBackgroundNearTransferController(
      backgroundState.intentsProtocolAssets,
      settings
    )
    nearState.controller = enabled ? controller : null
    const scope = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    const { chainId, rpcUrl } = scope
    nearState.monitor = createBackgroundNativeTransactionMonitor({
      family: 'near',
      chainId,
      alarm: NEAR_TRANSACTION_MONITOR_ALARM,
      label: CHAIN_FAMILY_POLICY.near.label,
      controller: getTrustedChainAdapter({
        family: 'near',
        capability: 'recovery',
        scope: controller
      }).recovery,
      monitor: new NearTransactionMonitor({
        repository: new IndexedDbTransactionRepository(),
        chainId,
        rpc: createConfiguredNearRpcClient({ chainId, rpcUrl })
      })
    })
    return () => {
      const handler = enabled ? createBackgroundNearDAppHandler(settings) : null
      nearState.dapp = handler
      if (!handler) return
      return [
        createDAppSessionScope(
          {
            family: 'near',
            chainId: scope.chainId,
            chainName: scope.displayName,
            iconChain: 'near',
            methods: NEAR_SESSION_METHODS,
            invoke: dispatchDAppChainRequest.bind(null, 'near')
          },
          handler
        )
      ]
    }
  }
}
