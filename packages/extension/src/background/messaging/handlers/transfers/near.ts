import { backgroundState } from '../../../bootstrap/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { NEAR_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { createNearWalletRuntimeError } from '@/core/chains/near'
import { mapNearWalletRuntimeError } from '../../../chains/near/near-wallet-runtime-error'
import { runWithSigningHost } from '../../../hardware/signing-host'
import type { RuntimeHandlerMap } from '../../types'
import { transferHandlers } from './operation'

const transfer = transferHandlers(
  () => backgroundState.nearTransferController,
  createNearWalletRuntimeError,
  error => {
    console.log('handleRuntimeMessage Error: %o', error)
    return mapNearWalletRuntimeError(error)
  },
  NEAR_TRANSACTION_MONITOR_ALARM
)

export const nearTransferHandlers: RuntimeHandlerMap = {
  PREPARE_NEAR_TRANSFER: transfer((nearController, message) =>
    nearController.prepare(message.intent, message.nearIntentsBinding, {
      stationPaysGas: message.stationPaysGas === true
    })
  ),
  GET_PENDING_NEAR_TRANSFER: transfer((nearController, message) =>
    nearController.getPendingApproval(message.transactionId)
  ),
  APPROVE_NEAR_TRANSFER: transfer(
    (nearController, message, sender) =>
      runWithSigningHost(sender, () =>
        getTrustedChainAdapter({
          family: 'near',
          capability: 'transaction',
          scope: nearController
        }).transaction.approve(message.transactionId, message.payloadFingerprint)
      ),
    { monitor: true }
  ),
  REJECT_NEAR_TRANSFER: transfer((nearController, message) =>
    nearController.reject(message.transactionId)
  ),
  RESUME_NEAR_TRANSFER: transfer(
    (nearController, message) =>
      getTrustedChainAdapter({
        family: 'near',
        capability: 'transaction',
        scope: nearController
      }).transaction.resume(message.transactionId),
    { monitor: true }
  )
}
