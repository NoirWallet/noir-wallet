import type {
  SignedBase64Transaction,
  TransactionNetworkAdapter
} from '@/core/chains/transaction-network-adapter'
import { broadcastBase64Transaction } from '../base64-transaction-adapter'
import type {
  NearBroadcastRpc,
  NearCommitBroadcastRpc,
  NearReadRpc,
  NearTransactionStatus
} from './near-rpc-types'

export const nearTransactionNetworkAdapter = {
  broadcastTransaction: broadcastBase64Transaction,
  submitSignedTransaction: (rpc, ...args) => rpc.broadcastSignedTransaction(...args),
  broadcastAndWait: (rpc, ...args) => rpc.broadcastSignedTransactionAndWait(...args),
  getTransactionStatus: (rpc, ...args) => rpc.getTransactionStatus(...args)
} satisfies TransactionNetworkAdapter<
  'near',
  SignedBase64Transaction<NearBroadcastRpc>,
  [
    rpc: Pick<NearReadRpc, 'getTransactionStatus'>,
    ...args: Parameters<NearReadRpc['getTransactionStatus']>
  ],
  NearTransactionStatus
> & {
  submitSignedTransaction: (
    rpc: NearBroadcastRpc,
    ...args: Parameters<NearBroadcastRpc['broadcastSignedTransaction']>
  ) => Promise<string>
  broadcastAndWait: (
    rpc: NearCommitBroadcastRpc,
    ...args: Parameters<NearCommitBroadcastRpc['broadcastSignedTransactionAndWait']>
  ) => ReturnType<NearCommitBroadcastRpc['broadcastSignedTransactionAndWait']>
}
