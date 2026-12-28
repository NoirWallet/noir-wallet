import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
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
    backgroundState.nearTransactionMonitor = controller
      ? createBackgroundNativeTransactionMonitor('near', controller)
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
