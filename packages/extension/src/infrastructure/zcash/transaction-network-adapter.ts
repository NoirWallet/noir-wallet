import type { TransactionNetworkAdapter } from '@/core/chains/transaction-network-adapter'
import { lookupTransaction, type TxLookup } from '@/infrastructure/chains/zcash/zcash-node-rpc'

export const zcashTransactionNetworkAdapter: TransactionNetworkAdapter<
  'zcash',
  never,
  Parameters<typeof lookupTransaction>,
  TxLookup
> = {
  getTransactionStatus: lookupTransaction
}
