import { useCallback, useLayoutEffect, useRef } from 'react'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { toast } from '@/store/toast-store'
import { transferAdapters } from '@/services/chains/transfer-adapters'
import { getActiveAccountKey } from '@/services/chains/zcash/zcash-transfer'
import type {
  SendTransactionParams,
  TransactionResult
} from '@/services/chains/zcash/zcash-transaction-types'

export type { SendTransactionParams, TransactionResult }

type SendOutcome = TransactionResult | { step: 'sync-required' }

interface SendAttempt {
  dismissNotice?: () => void
}

export function useTransaction() {
  const network = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const activeAttempt = useRef<SendAttempt | null>(null)
  const clearSyncNotice = useCallback(() => {
    activeAttempt.current?.dismissNotice?.()
    activeAttempt.current = null
  }, [])
  useLayoutEffect(
    () => clearSyncNotice,
    [clearSyncNotice, network, currentWalletId, currentAccountId]
  )

  const sendTransaction = useCallback(
    async (params: SendTransactionParams): Promise<SendOutcome> => {
      clearSyncNotice()
      const attempt: SendAttempt = {}
      activeAttempt.current = attempt
      const transfer = transferAdapters.zcash.buildTransaction(params, {
        currentNetwork: network,
        currentWalletId,
        currentAccountId,
        readSelection: useWalletStore.getState,
        refreshSelection: rehydrateWalletStore
      })
      const result = await transferAdapters.zcash.sendTransaction(transfer)
      if (result.step !== 'sync-required') return result
      if (
        activeAttempt.current === attempt &&
        getActiveAccountKey(useWalletStore.getState()) === result.accountKey
      ) {
        attempt.dismissNotice = toast.info('No funds sent. Confirm again after Zcash syncs.')
      }
      return { step: 'sync-required' }
    },
    [network, currentWalletId, currentAccountId, clearSyncNotice]
  )

  return { sendTransaction, clearSyncNotice }
}
