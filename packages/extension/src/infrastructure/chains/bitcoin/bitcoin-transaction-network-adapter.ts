import type { TransactionNetworkAdapter } from '@/core/chains/transaction-network-adapter'
import {
  broadcastSignedBitcoinTransaction,
  observeBitcoinTransaction,
  type BitcoinMonitorRpc,
  type BitcoinTransactionObservation,
  type BroadcastSignedBitcoinTransactionInput
} from './bitcoin-transaction-observer'

export const bitcoinTransactionNetworkAdapter: TransactionNetworkAdapter<
  'bitcoin',
  BroadcastSignedBitcoinTransactionInput,
  Parameters<typeof observeBitcoinTransaction>,
  BitcoinTransactionObservation,
  Pick<BitcoinMonitorRpc, 'getTransactionStatus'>
> = {
  broadcastTransaction: broadcastSignedBitcoinTransaction,
  getTransactionStatus: observeBitcoinTransaction,
  async hasTransaction(rpc, hash, signal) {
    await rpc.getTransactionStatus(hash, signal)
    return true
  }
}
