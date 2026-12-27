import { useEffect, useRef, type MutableRefObject } from 'react'
import { useNavigate } from '@/popup/provider/Router'
import {
  getConfirmationFailureResultCopy,
  getConfirmedTransactionResultCopy,
  getStandardTransactionResultCopy,
  getSubmittedTransactionResultCopy,
  TRANSACTION_PENDING_MESSAGE
} from '@/core/transactions/transaction-status-copy'
import { getZcashTransactionFailureMessage } from '@/services/chains/zcash/zcash-transaction-completion'
import { isTransactionStatusUpdatedMessage } from '@/types/transaction-messages'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { useAccountDataStore } from '@/store/account-data-store'
import type { useScope } from './use-scope'

export function useZcashSync(
  scope: ReturnType<typeof useScope>,
  leavingResultRef: MutableRefObject<boolean>
) {
  const { navigate } = useNavigate()
  const { data, resultAccountKey, resultTransactionId, updateStep } = scope
  const dataRef = useRef(data)

  useEffect(() => {
    dataRef.current = data
  }, [data])

  useEffect(() => {
    if (resultAccountKey && resultTransactionId) {
      void useAccountDataStore.getState().reloadTransactions(resultAccountKey)
    }
  }, [resultAccountKey, resultTransactionId])

  useEffect(() => {
    if (!data && !leavingResultRef.current) {
      navigate('/', { replace: true })
    }
  }, [data, leavingResultRef, navigate])

  useEffect(() => {
    const listener = (message: any, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      const currentData = dataRef.current

      if (
        message.type === 'ZCASH_TX_COMPLETED' &&
        currentData?.type === 'zcash' &&
        currentData.accountKey === message.accountKey &&
        currentData.transactionId === message.transactionId
      ) {
        if (message.error) {
          const outcomeStep = message.completionPending === true ? 'pending' : 'failed'
          const error =
            outcomeStep === 'pending'
              ? TRANSACTION_PENDING_MESSAGE
              : getZcashTransactionFailureMessage(message.error, message.errorCode)
          const copy = getStandardTransactionResultCopy(outcomeStep, {
            shield: currentData.customTitle?.includes('Shield'),
            error
          })
          updateStep(
            outcomeStep,
            {
              error,
              customTitle: copy.title,
              customDescription: copy.description
            },
            message.accountKey,
            message.transactionId
          )
        } else if (message.txHash) {
          const copy = getSubmittedTransactionResultCopy(
            currentData.customTitle?.includes('Shield')
          )
          updateStep(
            'submitted',
            {
              txHash: message.txHash,
              customTitle: copy.title,
              customDescription: copy.description
            },
            message.accountKey,
            message.transactionId
          )
        }
      }

      if (
        isTransactionStatusUpdatedMessage(message) &&
        currentData?.type === 'zcash' &&
        currentData.accountKey === message.accountKey &&
        currentData.transactionId === message.transactionId
      ) {
        if (message.status === 'success') {
          const copy = getConfirmedTransactionResultCopy()
          updateStep(
            'success',
            {
              customTitle: copy.title,
              customDescription: copy.description
            },
            message.accountKey,
            message.transactionId
          )
        } else if (message.status === 'failed') {
          const copy = getConfirmationFailureResultCopy(message.failureReason)
          updateStep(
            'failed',
            {
              customTitle: copy.title,
              customDescription: copy.description,
              accountKey: message.accountKey,
              transactionId: message.transactionId
            },
            message.accountKey,
            message.transactionId
          )
        }
        void useAccountDataStore.getState().reloadTransactions(message.accountKey)
      }
    }

    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [updateStep])
}
