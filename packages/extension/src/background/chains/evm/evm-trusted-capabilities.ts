import { evmTransactionNetworkAdapter } from '@/infrastructure/chains/evm/evm-transaction-network-adapter'
import { bindTransfer } from '../trusted-transaction-bindings'
import type { BackgroundEvmTransferController } from './evm-transfer-controller'
import type { BackgroundEvmTransferRouter } from './evm-transfer-router'

export const evmTrustedCapabilities = {
  monitor: { getStatus: evmTransactionNetworkAdapter.getTransactionStatus },
  transaction: (controller: BackgroundEvmTransferRouter) => bindTransfer(controller),
  dappTransaction: (controller: BackgroundEvmTransferController) => ({
    approve: controller.approveForDApp.bind(controller)
  })
}
