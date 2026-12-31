import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { toast } from '@/store/toast-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { presentError } from '@/lib/errors'
import {
  InvalidApprovalReview,
  requireBonsaiApprovalReview,
  requirePendingApproval
} from '@/services/dapp/dapp-approval-request'
import {
  approvePendingRequest,
  pendingZcashApprovalResult,
  rejectPendingApproval,
  submitReviewedApproval,
  subscribeToApprovalTransactionResult
} from '@/services/dapp/approval-submit'
import { finishExtensionPrompt } from '@/popup/surface/extension-prompt-surface'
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
      } catch {
        input.setError({ key: 'dapp.rejectionFailed' })
        input.setIsLoading(false)
        return false
      }
      finishExtensionPrompt()
      return false
    }

    input.setIsLoading(true)
    try {
      const requestId = input.requestId
      if (!requestId) throw new Error(t('dapp.approvalUnavailable'))
      if (flags.requiresZcashAccountReady) {
        if (fees.isBonsai) {
          await requireBonsaiApprovalReview(
            requestId,
            input.action,
            input.data,
            t('dapp.invalidFeeReview')
          )
        } else {
          await requirePendingApproval(requestId)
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
        setResult(pendingZcashApprovalResult(input.action, input.data), '/')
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
        const response = await submitReviewedApproval(requestId, input.data, {
          inlineSigning: options?.inlineSigning,
          hasShieldDepositFee: fees.hasShieldDepositFee,
          privacyTransferEligible: privacy.privacyTransferEligible,
          selectsAccounts: MULTI_ACCOUNT_CONNECT_ACTIONS.has(input.action),
          selectedIds: input.selectedIds,
          isMultichainConnect: flags.isMultichainConnect,
          selectedScopes: input.selectedScopes
        })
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
      } else if (err instanceof InvalidApprovalReview) {
        input.setError({ key: 'dapp.invalidFeeReview' })
      } else if (fees.hasShieldDepositFee) {
        toast.error(presentError(err, t, t('dapp.decisionFailed')))
      } else {
        const message = presentError(err, t, t('dapp.decisionFailed'))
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
