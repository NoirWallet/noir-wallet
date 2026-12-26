import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from '@/i18n'
import { toast } from '@/store/toast-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { getZcashTransactionFailureMessage } from '@/services/chains/zcash/zcash-transaction-completion'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { readShieldDepositFee } from '@/services/dapp/dapp-approval-request'
import { finishExtensionPrompt } from '@/services/dapp/extension-prompt-surface'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { MULTI_ACCOUNT_CONNECT_ACTIONS, type ApprovalActionFlags } from '../utils/actions'

export function useDecision(input: {
  readonly requestId: string | null
  readonly site: DAppSite | null
  readonly viewingKeyReview: unknown
  readonly action: string
  readonly flags: ApprovalActionFlags
  readonly data: any
  readonly isLoading: boolean
  readonly setIsLoading: (value: boolean) => void
  readonly setError: (value: string | { key: import('@/i18n').MessageKey }) => void
  readonly setCanRetryLoad: (value: boolean) => void
  readonly walletReady: boolean
  readonly isBonsai: boolean
  readonly bonsaiFee: { feeZats: number } | null
  readonly privacyUpdateError: string
  readonly privacyRevisionReady: boolean
  readonly sendPrivately: boolean
  readonly privateTransferReady: boolean
  readonly privacyTransferEligible: boolean
  readonly hasShieldDepositFee: boolean
  readonly applyShieldFee: (fee: ReturnType<typeof readShieldDepositFee>) => void
  readonly abortShieldFeeSubscription: () => void
  readonly fetchedRequestId: MutableRefObject<string | null>
  readonly selectedIds: string[]
  readonly selectedScopes: Record<string, string[]>
  readonly recheckTieredFee: () => Promise<{
    marginalFeeZats: number
    feeQuoteId: string
    feeTier: string
    feeZats: number
  } | null>
  readonly retryFeeEstimate: () => void
}) {
  const { t } = useTranslation()
  const { setResult, updateStep, data: resultData, clear } = useTransactionResultStore()
  const [showResult, setShowResult] = useState(false)
  const [inlineSigningActive, setInlineSigningActive] = useState(false)
  const decisionInFlight = useRef(false)
  const resultListenerRef = useRef<
    Parameters<typeof chrome.runtime.onMessage.addListener>[0] | null
  >(null)

  useEffect(
    () => () => {
      if (resultListenerRef.current)
        chrome.runtime.onMessage.removeListener(resultListenerRef.current)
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
        (input.isBonsai && (!input.walletReady || !input.bonsaiFee)) ||
        !!input.privacyUpdateError ||
        !input.privacyRevisionReady ||
        (input.sendPrivately && !input.privateTransferReady))
    )
      return false
    if (decisionInFlight.current) return false
    decisionInFlight.current = true
    input.abortShieldFeeSubscription()

    if (!approved) {
      input.setIsLoading(true)
      try {
        await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId: input.requestId,
          success: false
        })
      } catch (err) {
        console.error('Failed to send rejection:', err)
      }
      finishExtensionPrompt()
      return false
    }

    input.setIsLoading(true)
    try {
      if (input.flags.requiresZcashAccountReady) {
        const response = await chrome.runtime.sendMessage({
          type: 'GET_PENDING_REQUEST',
          requestId: input.requestId
        })
        if (response?.error || !response?.request) {
          throw new Error(getResponseErrorMessage(response) || 'Request not found or expired')
        }
        if (
          input.isBonsai &&
          (response.request.action !== input.action ||
            response.request.data?.fundingSource !== 'bonsai' ||
            response.request.data.bonsaiFeeZats !== input.data.bonsaiFeeZats ||
            response.request.data.sourceAddress !== input.data.sourceAddress ||
            response.request.data.to !== input.data.to ||
            response.request.data.amount !== input.data.amount)
        ) {
          throw new Error(t('dapp.invalidFeeReview'))
        }
      }

      if (input.flags.isSend || input.flags.isShield) {
        const approvalFee = input.isBonsai
          ? input.bonsaiFee && { feeZats: input.bonsaiFee.feeZats }
          : await input.recheckTieredFee()
        if (!approvalFee) {
          input.retryFeeEstimate()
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

        const resultListener = (msg: any, sender: chrome.runtime.MessageSender) => {
          if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
          if (msg.type === 'DAPP_TX_RESULT' && msg.requestId === input.requestId) {
            chrome.runtime.onMessage.removeListener(resultListener)
            if (resultListenerRef.current === resultListener) resultListenerRef.current = null
            if (msg.success) {
              updateStep('submitted', { txHash: msg.txHash })
            } else if (msg.completionPending === true) {
              updateStep('pending', { error: TRANSACTION_PENDING_MESSAGE })
            } else {
              updateStep('failed', { error: getZcashTransactionFailureMessage(msg.error) })
            }
          }
        }
        resultListenerRef.current = resultListener
        chrome.runtime.onMessage.addListener(resultListener)
        const response = await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId: input.requestId,
          success: true,
          ...approvalFee
        })
        if (response?.success !== true)
          throw new Error(
            getResponseErrorMessage(response) || 'The approval could not be completed'
          )
        return true
      } else {
        const response = (await chrome.runtime.sendMessage({
          type: 'DAPP_APPROVAL_RESULT',
          requestId: input.requestId,
          success: true,
          ...(options?.inlineSigning ? { inlineSigning: true } : {}),
          ...(input.hasShieldDepositFee
            ? { feeZats: readShieldDepositFee(input.data).feeZats }
            : {}),
          ...(input.privacyTransferEligible
            ? { transferPrivacyRevision: input.data.transferPrivacyRevision }
            : {}),
          ...(MULTI_ACCOUNT_CONNECT_ACTIONS.has(input.action) &&
          (input.data.accounts?.length ?? 0) > 0
            ? { selectedIds: input.selectedIds }
            : {}),
          ...(input.flags.isMultichainConnect ? { selectedScopes: input.selectedScopes } : {})
        })) as { success?: boolean; error?: string; review?: unknown } | undefined
        if (input.hasShieldDepositFee && input.fetchedRequestId.current !== input.requestId)
          return false
        if (input.hasShieldDepositFee && response?.review !== undefined) {
          input.applyShieldFee(readShieldDepositFee(response.review))
        } else if (response?.success !== true) {
          throw new Error(
            getResponseErrorMessage(response) || 'The approval could not be completed'
          )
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
      if (input.hasShieldDepositFee && input.fetchedRequestId.current !== input.requestId)
        return false
      if (resultListenerRef.current) {
        chrome.runtime.onMessage.removeListener(resultListenerRef.current)
        resultListenerRef.current = null
      }
      if (input.action === 'exportViewingKey') {
        input.setError({ key: 'dapp.shareKeyFailed' })
      } else if (input.hasShieldDepositFee) {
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
