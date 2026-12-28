import type { BackgroundBitcoinTransactionMonitor } from './bitcoin-transaction-monitor'
import type { createBackgroundBitcoinTransferController } from './bitcoin-transfer'
import type { createBackgroundBitcoinDAppHandler } from '../../dapp/bitcoin/bitcoin-dapp'

export const bitcoinState = {
  monitor: null as BackgroundBitcoinTransactionMonitor | null,
  controller: null as ReturnType<typeof createBackgroundBitcoinTransferController> | null,
  dapp: undefined as unknown as ReturnType<typeof createBackgroundBitcoinDAppHandler>
}
