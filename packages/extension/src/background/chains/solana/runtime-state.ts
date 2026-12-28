import type { createBackgroundNativeTransactionMonitor } from '../native/native-transaction-monitor'
import type { createBackgroundSolanaDAppHandler } from '../../dapp/solana/solana-dapp'
import type { createBackgroundSolanaTransferController } from './solana-transfer'

export const solanaState = {
  monitor: null as ReturnType<typeof createBackgroundNativeTransactionMonitor> | null,
  controller: null as ReturnType<typeof createBackgroundSolanaTransferController> | null,
  dapp: null as ReturnType<typeof createBackgroundSolanaDAppHandler> | null
}
