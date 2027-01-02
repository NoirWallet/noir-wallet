import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'
import { bindNativeRecovery, bindTransfer } from '../trusted-transaction-bindings'
import type { BackgroundNearTransferController } from './near-transfer-controller'

export const nearTrustedCapabilities = {
  monitor: { getStatus: nearTransactionNetworkAdapter.getTransactionStatus },
  transaction: (controller: BackgroundNearTransferController) => bindTransfer(controller),
  recovery: bindNativeRecovery
}
