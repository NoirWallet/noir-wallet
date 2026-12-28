import type {
  SignedBase64Transaction,
  TransactionNetworkAdapter
} from '@/core/chains/transaction-network-adapter'
import { broadcastBase64Transaction } from '../base64-transaction-adapter'
import type { SolanaBroadcastRpc, SolanaReadRpc, SolanaSignatureStatus } from './solana-rpc-types'

export const solanaTransactionNetworkAdapter = {
  broadcastTransaction: broadcastBase64Transaction,
  submitSignedTransaction: (rpc, ...args) => rpc.broadcastSignedTransaction(...args),
  getTransactionStatus: (rpc, ...args) => rpc.getSignatureStatus(...args)
} satisfies TransactionNetworkAdapter<
  'solana',
  SignedBase64Transaction<SolanaBroadcastRpc>,
  [
    rpc: Pick<SolanaReadRpc, 'getSignatureStatus'>,
    ...args: Parameters<SolanaReadRpc['getSignatureStatus']>
  ],
  SolanaSignatureStatus
> & {
  submitSignedTransaction: (
    rpc: SolanaBroadcastRpc,
    ...args: Parameters<SolanaBroadcastRpc['broadcastSignedTransaction']>
  ) => Promise<string>
}
