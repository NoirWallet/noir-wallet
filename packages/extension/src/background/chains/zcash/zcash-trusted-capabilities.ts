import { zcashTransactionNetworkAdapter } from '@/infrastructure/zcash/transaction-network-adapter'
import type { ZcashTxMonitor } from './zcash-tx-monitor'

export const zcashTrustedCapabilities = {
  monitor: { getStatus: zcashTransactionNetworkAdapter.getTransactionStatus },
  recovery: (monitor: ZcashTxMonitor) => ({
    recoverUncertainSend: monitor.recoverUncertainSend.bind(monitor),
    restoreStuckWithdrawals: monitor.restoreStuckWithdrawals.bind(monitor)
  })
}
