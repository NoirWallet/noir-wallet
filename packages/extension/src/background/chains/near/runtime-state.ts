import type { createBackgroundNativeTransactionMonitor } from '../native/native-transaction-monitor'
import type { createBackgroundNearDAppHandler } from '../../dapp/near/near-dapp'
import type { createBackgroundNearTransferController } from './near-transfer'

export const nearState = {
  monitor: null as ReturnType<typeof createBackgroundNativeTransactionMonitor> | null,
  controller: null as ReturnType<typeof createBackgroundNearTransferController> | null,
  dapp: null as ReturnType<typeof createBackgroundNearDAppHandler> | null
}
