import { useCallback, useLayoutEffect, useRef } from 'react'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { toast } from '@/store/toast-store'
import { getChainAdapter } from '@/services/chains'
import { getActiveAccountKey } from '@/services/chains/zcash/zcash-transfer'
import type {
  SendTransactionParams,
  TransactionResult
} from '@/services/chains/zcash/zcash-transaction-types'

const zcashAdapter = getChainAdapter('zcash')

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
      const transfer = zcashAdapter.transaction.buildTransaction(params, {
        currentNetwork: network,
        currentWalletId,
        currentAccountId,
        readSelection: useWalletStore.getState,
        refreshSelection: rehydrateWalletStore
      })
      const result = await zcashAdapter.transaction.sendTransaction(transfer)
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
