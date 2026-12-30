import { nearState } from '../../../chains/near/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { NEAR_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { createNearWalletRuntimeError } from '@/core/chains/near'
import { mapNearWalletRuntimeError } from '../../../chains/near/near-wallet-runtime-error'
import { registerTransferHandlers } from './operation'

export const { handlers: nearTransferHandlers } = registerTransferHandlers({
  family: 'near',
  current: () => nearState.controller,
  bindTransaction: (family, scope) =>
    getTrustedChainAdapter({ family, capability: 'transaction', scope }).transaction,
  prepare: (
    controller,
    message: { intent: unknown; nearIntentsBinding?: unknown; stationPaysGas?: boolean }
  ) =>
    controller.prepare(message.intent, message.nearIntentsBinding, {
      stationPaysGas: true,
      allowInactiveSender: true
    }),
  createError: createNearWalletRuntimeError,
  mapError: error => {
    console.log('handleRuntimeMessage Error: %o', error)
    return mapNearWalletRuntimeError(error)
  },
  monitorAlarm: NEAR_TRANSACTION_MONITOR_ALARM,
  approvalSigningHost: true
})
