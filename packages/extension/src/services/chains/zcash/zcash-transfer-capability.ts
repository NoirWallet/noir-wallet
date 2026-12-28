import {
  buildZcashTransaction,
  getZcashAccountChangedMessage,
  sendZcashTransaction
} from './zcash-transfer'
import { buildAccountKey } from '@/core/wallet/account-scope'
import type { TransferScope } from '../account-transfer'
import { zcashWalletRuntimeClient } from './zcash-wallet-runtime-client'

const transfer = {
  buildTransaction: buildZcashTransaction,
  estimateFee: zcashWalletRuntimeClient.estimateTransferFee,
  estimateMax: zcashWalletRuntimeClient.estimateMaxTransfer,
  sendTransaction: sendZcashTransaction
}

export const zcashTransferCapability = {
  ...transfer,
  forAccount(scope: TransferScope) {
    const expectedAccountKey = buildAccountKey(scope.network, scope.keyDomainId, scope.accountId)
    return Object.freeze({
      kind: 'payment' as const,
      ...transfer,
      buildTransaction(
        params: Parameters<typeof buildZcashTransaction>[0],
        selection: Parameters<typeof buildZcashTransaction>[1]
      ) {
        if (params.expectedAccountKey && params.expectedAccountKey !== expectedAccountKey)
          throw new Error(getZcashAccountChangedMessage(params))
        return buildZcashTransaction({ ...params, expectedAccountKey }, selection)
      },
      async sendTransaction(review: ReturnType<typeof buildZcashTransaction>) {
        if (review.params.expectedAccountKey !== expectedAccountKey)
          throw new Error(getZcashAccountChangedMessage(review.params))
        return sendZcashTransaction(review)
      }
    })
  }
}
