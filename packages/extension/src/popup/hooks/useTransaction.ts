import { useCallback, useLayoutEffect, useRef } from 'react'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { toast } from '@/store/toast-store'
import { getZcashChainId } from '@/core/chains/registry'
import { getChainAdapter } from '@/services/chains'
import {
  getActiveAccountKey,
  getZcashAccountChangedMessage
} from '@/services/chains/zcash/zcash-transfer'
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
      const selection = {
        currentNetwork: network,
        currentWalletId,
        currentAccountId,
        readSelection: useWalletStore.getState,
        refreshSelection: rehydrateWalletStore
      }
      const accountKey = getActiveAccountKey(selection)
      const accountChanged = {
        step: 'failed',
        error: getZcashAccountChangedMessage(params)
      } as const
      if (params.expectedAccountKey && params.expectedAccountKey !== accountKey)
        return accountChanged
      if (!currentWalletId || !currentAccountId)
        return { step: 'failed', error: 'No active account selected' }
      if (getActiveAccountKey(selection.readSelection()) !== accountKey) return accountChanged

      const adapter = await getChainAdapter({
        family: 'zcash',
        chainId: getZcashChainId(network),
        walletId: currentWalletId,
        accountId: currentAccountId
      }).catch(() => null)
      if (getActiveAccountKey(selection.readSelection()) !== accountKey) return accountChanged
      if (!adapter)
        return { step: 'failed', error: 'Unable to verify the active account. Please try again.' }
      if (!adapter.transaction)
        return { step: 'failed', error: 'Transfer unavailable for this account and network' }

      const transfer = adapter.transaction.buildTransaction(params, selection)
      const result = await adapter.transaction.sendTransaction(transfer)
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
