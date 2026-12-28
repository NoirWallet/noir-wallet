import type { TransactionNetworkAdapter } from '@/core/chains/contracts/network'
import { lookupTransaction, type TxLookup } from '@/infrastructure/chains/zcash/zcash-node-rpc'

export const zcashTransactionNetworkAdapter: TransactionNetworkAdapter<
  'zcash',
  never,
  Parameters<typeof lookupTransaction>,
  TxLookup
> = {
  getTransactionStatus: lookupTransaction
}
