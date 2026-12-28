import type { TransactionAdapter } from '@/core/chains/contracts/transaction'
import { buildZcashTransaction, sendZcashTransaction } from './zcash-transfer'
import { zcashWalletRuntimeClient } from './zcash-wallet-runtime-client'

export const zcashTransferCapability = {
  buildTransaction: buildZcashTransaction,
  estimateFee: zcashWalletRuntimeClient.estimateTransferFee,
  sendTransaction: sendZcashTransaction
} satisfies TransactionAdapter<
  Parameters<typeof buildZcashTransaction>,
  ReturnType<typeof buildZcashTransaction>,
  Parameters<typeof zcashWalletRuntimeClient.estimateTransferFee>,
  Awaited<ReturnType<typeof zcashWalletRuntimeClient.estimateTransferFee>>,
  Awaited<ReturnType<typeof sendZcashTransaction>>
>
