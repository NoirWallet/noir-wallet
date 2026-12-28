import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { bindNativeRecovery, bindTransfer } from '../trusted-transaction-bindings'
import type { BackgroundSolanaTransferController } from './solana-transfer-controller'

export const solanaTrustedCapabilities = {
  monitor: { getStatus: solanaTransactionNetworkAdapter.getTransactionStatus },
  transaction: (controller: BackgroundSolanaTransferController) => bindTransfer(controller),
  recovery: bindNativeRecovery
}
