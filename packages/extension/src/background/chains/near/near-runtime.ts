import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { getNearNetworkConfig } from '@/config/networks'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { NearTransactionMonitor } from '@/services/chains/near/near-transaction-monitor'
import { getTrustedChainAdapter } from '../index'
import { networkSwitchNearPending } from '../../bootstrap/context'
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
  mountBefore: 'session',
  bindAfterTasks: true,
  mount: ({ settings }) => {
    const controller = areNearOperationsEnabled()
      ? createBackgroundNearTransferController(backgroundState.intentsProtocolAssets, settings)
      : null
    backgroundState.nearTransferController = controller
    const { chainId, rpcUrl } = getNearNetworkConfig(DEFAULT_NETWORK)
    backgroundState.nearTransactionMonitor = controller
      ? createBackgroundNativeTransactionMonitor({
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
      : null
    return () => {
      const handler = controller ? createBackgroundNearDAppHandler(settings) : null
      backgroundState.nearDAppHandler = handler
      if (!handler) return
      const scope = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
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
