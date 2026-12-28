import type { TransactionNetworkAdapter } from '@/core/chains/transaction-network-adapter'
import type { EvmBroadcastRpc } from './evm-rpc-client'
import {
  broadcastSignedEvmTransaction,
  observeEvmTransaction,
  type BroadcastSignedEvmTransactionInput,
  type EvmTransactionObservation
} from './evm-transaction-observer'

export const evmTransactionNetworkAdapter: TransactionNetworkAdapter<
  'evm',
  BroadcastSignedEvmTransactionInput,
  Parameters<typeof observeEvmTransaction>,
  EvmTransactionObservation | null,
  Pick<EvmBroadcastRpc, 'hasTransaction'>
> & {
  submitSignedTransaction: (
    rpc: Pick<EvmBroadcastRpc, 'broadcastRawTransaction'>,
    raw: string,
    signal?: AbortSignal
  ) => Promise<string>
} = {
  broadcastTransaction: broadcastSignedEvmTransaction,
  submitSignedTransaction: (rpc, raw, signal) => rpc.broadcastRawTransaction(raw, signal),
  getTransactionStatus: observeEvmTransaction,
  hasTransaction: (rpc, hash, signal) => rpc.hasTransaction(hash, signal)
}
