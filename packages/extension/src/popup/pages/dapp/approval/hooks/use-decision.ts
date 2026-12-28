import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { toast } from '@/store/toast-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { classifyError } from '@/lib/errors'
import { readShieldDepositFee, requirePendingApproval } from '@/services/dapp/dapp-approval-request'
import {
  approvePendingRequest,
  rejectPendingApproval,
  subscribeToApprovalTransactionResult
} from '@/services/dapp/approval-submit'
import { finishExtensionPrompt } from '@/services/dapp/extension-prompt-surface'
import { MULTI_ACCOUNT_CONNECT_ACTIONS, type ApprovalActionFlags } from '../utils/actions'
import type { useFees } from './use-fees'
import type { usePrivacy } from './use-privacy'
import type { ApprovalRequestState } from './use-request'

export function useDecision(
  input: ApprovalRequestState,
  flags: ApprovalActionFlags,
  fees: ReturnType<typeof useFees>,
  privacy: ReturnType<typeof usePrivacy>
) {
  const { t } = useTranslation()
  const { setResult, updateStep, data: resultData, clear } = useTransactionResultStore()
  const [showResult, setShowResult] = useState(false)
  const [inlineSigningActive, setInlineSigningActive] = useState(false)
  const decisionInFlight = useRef(false)
  const unsubscribeResult = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      unsubscribeResult.current?.()
    },
    []
  )

  const handleDecision = async (
    approved: boolean,
    viewingKeyAcknowledged = false,
    options?: {
      readonly inlineSigning?: boolean
      readonly onFailure?: (message: string) => void
    }
  ): Promise<boolean> => {
    input.setCanRetryLoad(false)
    if (approved && !input.site) return false
    if (approved && input.viewingKeyReview && !viewingKeyAcknowledged) return false
    if (
      approved &&
      (input.isLoading ||
        (fees.isBonsai && (!input.walletReady || !fees.bonsaiFee)) ||
        !!privacy.privacyUpdateError ||
        !privacy.privacyRevisionReady ||
        (privacy.sendPrivately && !privacy.privateTransferReady))
    )
      return false
    if (decisionInFlight.current) return false
    decisionInFlight.current = true
    fees.abortShieldFeeSubscription()

    if (!approved) {
      input.setIsLoading(true)
      try {
        await rejectPendingApproval(input.requestId)
      } catch (err) {
        console.error('Failed to send rejection:', err)
      }
      finishExtensionPrompt()
      return false
    }

    input.setIsLoading(true)
    try {
      const requestId = input.requestId
      if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
      if (flags.requiresZcashAccountReady) {
        const request = await requirePendingApproval(requestId)
        if (
          fees.isBonsai &&
          (request.action !== input.action ||
            request.action === 'exportViewingKey' ||
            request.data.fundingSource !== 'bonsai' ||
            request.data.bonsaiFeeZats !== input.data.bonsaiFeeZats ||
            request.data.sourceAddress !== input.data.sourceAddress ||
            request.data.to !== input.data.to ||
            request.data.amount !== input.data.amount)
        ) {
          throw new Error(t('dapp.invalidFeeReview'))
        }
      }

      if (flags.isSend || flags.isShield) {
        const approvalFee = fees.isBonsai
          ? fees.bonsaiFee && { feeZats: fees.bonsaiFee.feeZats }
          : await fees.recheckTieredFee()
        if (!approvalFee) {
          fees.feeEstimate.retry()
          input.setIsLoading(false)
          decisionInFlight.current = false
          return false
        }
        setResult(
          {
            type: 'zcash',
            step: 'pending',
            amount: input.data.amount || '0',
            toAddress: input.action === 'shieldFunds' ? 'Shielded Pool' : input.data.to,
            showTo: input.action === 'sendTransaction'
          },
          '/'
        )
        setShowResult(true)

        const unsubscribe = subscribeToApprovalTransactionResult(
          requestId,
          ({ step, ...result }) => {
            if (unsubscribeResult.current === unsubscribe) unsubscribeResult.current = null
            updateStep(step, result)
          }
        )
        unsubscribeResult.current = unsubscribe
        await approvePendingRequest(requestId, approvalFee)
        return true
      } else {
        const response = await approvePendingRequest(
          requestId,
          {
            ...(options?.inlineSigning ? { inlineSigning: true } : {}),
            ...(fees.hasShieldDepositFee
              ? { feeZats: readShieldDepositFee(input.data).feeZats }
              : {}),
            ...(privacy.privacyTransferEligible
              ? { transferPrivacyRevision: input.data.transferPrivacyRevision }
              : {}),
            ...(MULTI_ACCOUNT_CONNECT_ACTIONS.has(input.action) &&
            (input.data.accounts?.length ?? 0) > 0
              ? { selectedIds: input.selectedIds }
              : {}),
            ...(flags.isMultichainConnect ? { selectedScopes: input.selectedScopes } : {})
          },
          fees.hasShieldDepositFee
        )
        if (fees.hasShieldDepositFee && input.fetchedRequestId.current !== input.requestId)
          return false
        if (response.status === 'shield-fee-review') {
          fees.applyShieldFee(response.fee)
        } else if (options?.inlineSigning) {
          input.setIsLoading(false)
          decisionInFlight.current = false
          return true
        } else {
          finishExtensionPrompt()
          return true
        }
      }
    } catch (err) {
      if (fees.hasShieldDepositFee && input.fetchedRequestId.current !== input.requestId)
        return false
      unsubscribeResult.current?.()
      unsubscribeResult.current = null
      if (input.action === 'exportViewingKey') {
        input.setError({ key: 'dapp.shareKeyFailed' })
      } else if (fees.hasShieldDepositFee) {
        toast.error(classifyError(err).userMessage)
      } else {
        console.error('Failed to send decision:', err)
        const message = classifyError(err).userMessage
        if (options?.onFailure) options.onFailure(message)
        else input.setError(message)
      }
    }
    input.setIsLoading(false)
    decisionInFlight.current = false
    return false
  }

  return {
    showResult,
    resultData,
    clear,
    inlineSigningActive,
    setInlineSigningActive,
    handleDecision
  }
}
