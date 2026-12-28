import { buildZcashTransaction, sendZcashTransaction } from './zcash-transfer'
import { zcashWalletRuntimeClient } from './zcash-wallet-runtime-client'

export const zcashTransferCapability = {
  buildTransaction: buildZcashTransaction,
  estimateFee: zcashWalletRuntimeClient.estimateTransferFee,
  sendTransaction: sendZcashTransaction
}
