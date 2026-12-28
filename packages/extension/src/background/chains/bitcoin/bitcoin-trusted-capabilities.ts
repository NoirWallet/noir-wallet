import { bitcoinTransactionNetworkAdapter } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-network-adapter'
import { bindTransfer } from '../trusted-transaction-bindings'
import type { BackgroundBitcoinTransferController } from './bitcoin-transfer-controller'

export const bitcoinTrustedCapabilities = {
  monitor: { getStatus: bitcoinTransactionNetworkAdapter.getTransactionStatus },
  transaction: (controller: BackgroundBitcoinTransferController) => bindTransfer(controller),
  dappTransaction: (controller: BackgroundBitcoinTransferController) => ({
    approve: controller.approveForDApp.bind(controller)
  })
}
