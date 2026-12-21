import { useEffect, useRef, type RefObject } from 'react'
import { useTranslation } from '@/i18n'
import type { SwapApprovalContinuation } from '@/background/swap-approval-continuation'
import type { RheaSwapQuoteView } from '@/core/services/rhea-swap'
import { isRetryableSwapRead } from '@/popup/services/rhea-swap-client'
import {
  continueSubmittedSwapApproval,
  getSubmittedSwapApprovalChainId,
  hasSubmittedSwapApprovalAllowance,
  readSubmittedSwapApprovalStatus,
  swapApprovalContinuationClient,
  type SubmittedSwapApproval,
  type SwapApprovalIntent,
  type SwapApprovalReview
} from '@/popup/services/swap-approval-continuation-client'

export type { SubmittedSwapApproval } from '@/popup/services/swap-approval-continuation-client'

export type SwapApprovalError = { readonly message: string; readonly approvalFailed: boolean }

export function useSwapApprovalContinuation({
  phase,
  approval,
  continuation,
  walletId,
  accountId,
  intent,
  requestKey,
  quote,
  quoteKey,
  preparing,
  sequence,
  onPreparing,
  onError,
  onReady
}: {
  readonly phase: 'input' | 'review' | 'approval-pending'
  readonly approval: SubmittedSwapApproval | null
  readonly continuation: SwapApprovalContinuation | undefined
  readonly walletId: string | null
  readonly accountId: string | null
  readonly intent: SwapApprovalIntent
  readonly requestKey: string | undefined
  readonly quote: RheaSwapQuoteView | null
  readonly quoteKey: string | null
  readonly preparing: RefObject<boolean>
  readonly sequence: RefObject<number>
  readonly onPreparing: (value: boolean) => void
  readonly onError: (error: SwapApprovalError | null) => void
  readonly onReady: (result: SwapApprovalReview) => void
}) {
  const { t } = useTranslation()
  const completedApprovalId = useRef<string | null>(null)
  const chainId = getSubmittedSwapApprovalChainId(approval)

  const continueAfterApproval = async (automatic = false) => {
    if (!approval || !chainId || !requestKey || preparing.current) return
    preparing.current = true
    onPreparing(true)
    onError(null)
    const requestSequence = ++sequence.current
    try {
      const result = await continueSubmittedSwapApproval({
        approval,
        chainId,
        continuation,
        intent,
        requestKey,
        quote,
        quoteKey
      })
      if (requestSequence !== sequence.current) return
      if (result === 'pending') return result
      if (continuation) completedApprovalId.current = continuation.transactionId
      onReady(result)
    } catch (error) {
      if (requestSequence !== sequence.current) return
      console.error(error)
      if (automatic && isRetryableSwapRead(error)) return 'pending'
      onError({ message: t('swap.checkDetails'), approvalFailed: false })
    } finally {
      preparing.current = false
      onPreparing(false)
    }
  }

  const continueRef = useRef(continueAfterApproval)
  continueRef.current = continueAfterApproval

  useEffect(() => {
    if (phase !== 'approval-pending' || !approval || !walletId || !accountId || !chainId) return
    let active = true
    let timer: number | undefined
    const poll = async () => {
      if (!active) return
      if (preparing.current) {
        timer = window.setTimeout(poll, 2_000)
        return
      }
      try {
        const status = await readSubmittedSwapApprovalStatus({
          walletId,
          accountId,
          transactionId: approval.graph.root.id
        })
        if (!active) return
        if (status.status === 'failed') {
          console.error(status.failure ?? 'Token approval failed')
          onError({ message: t('swap.approveAgain'), approvalFailed: true })
          return
        }
        if (status.status === 'pending') {
          timer = window.setTimeout(poll, 2_000)
          return
        }
        const hasAllowance = await hasSubmittedSwapApprovalAllowance(chainId, approval)
        if (!active) return
        if (!hasAllowance) {
          timer = window.setTimeout(poll, 2_000)
          return
        }
        const result = await continueRef.current(true)
        if (active && result === 'pending') timer = window.setTimeout(poll, 2_000)
      } catch (error) {
        if (active) {
          console.error(error)
          timer = window.setTimeout(poll, 2_000)
        }
      }
    }
    void poll()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [phase, approval, walletId, accountId, chainId, preparing, requestKey, onError, t])

  useEffect(() => {
    if (phase !== 'review' || !completedApprovalId.current) return
    const transactionId = completedApprovalId.current
    completedApprovalId.current = null
    void swapApprovalContinuationClient.clear(transactionId).catch(() => {})
  }, [phase])

  return () => continueAfterApproval()
}
