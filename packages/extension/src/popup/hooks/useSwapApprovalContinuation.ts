import { useEffect, useRef, type RefObject } from 'react'
import { useTranslation } from '@/i18n'
import type { SwapApprovalContinuation } from '@/background/swap-approval-continuation'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { RheaSwapQuoteView } from '@/core/services/rhea-swap'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import {
  waitForHardwareSignSurfaceEnd,
  type PendingHardwareSignSurface
} from '@/lib/hardware/sign-launcher'
import { evmWalletClient } from '@/popup/services/evm-wallet-client'
import { isRetryableSwapRead } from '@/popup/services/rhea-swap-client'
import {
  continueSubmittedSwapApproval,
  getSubmittedSwapApprovalChainId,
  hasSubmittedSwapApprovalAllowance,
  readSubmittedSwapApprovalStatus,
  reconcileLedgerSwapApproval,
  swapApprovalContinuationClient,
  type SubmittedSwapApproval as RecordedSwapApproval,
  type SwapApprovalIntent,
  type SwapApprovalReview
} from '@/popup/services/swap-approval-continuation-client'

export interface SubmittedSwapApproval extends RecordedSwapApproval {
  readonly signer?: PendingHardwareSignSurface
}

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
  onApprovalSubmitted,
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
  readonly onApprovalSubmitted: (approval: SubmittedSwapApproval) => void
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
    const { id: transactionId, scope } = approval.graph.root
    if (
      scope.keyDomainId !== parseKeyDomainId(walletId) ||
      scope.accountId !== parseAccountId(accountId)
    ) {
      return
    }
    let active = true
    let timer: number | undefined
    const repository = new IndexedDbTransactionRepository()
    const readGraph = () => repository.get(scope, transactionId)
    const signerWait = new AbortController()
    let signerEnd: 'closed' | 'navigated' | 'expired' | undefined
    if (approval.signer) {
      void waitForHardwareSignSurfaceEnd(approval.signer, signerWait.signal).then(reason => {
        if (reason !== 'aborted') signerEnd = reason
      })
    }
    const poll = async () => {
      if (!active) return
      if (preparing.current) {
        timer = window.setTimeout(poll, 2_000)
        return
      }
      try {
        if (approval.signer) {
          const state = await reconcileLedgerSwapApproval({
            signerEnded: () => signerEnd !== undefined,
            signal: signerWait.signal,
            readGraph,
            rejectTransfer: () => evmWalletClient.rejectTransfer(transactionId),
            hasUnsignedRequest: async () =>
              (await evmWalletClient.getExternalSigningRequest(transactionId)) !== null
          })
          if (!active) return
          if (state.kind === 'submitted') {
            onError(null)
            onApprovalSubmitted({ ...approval, graph: state.graph, signer: undefined })
          } else if (state.kind === 'waiting') {
            timer = window.setTimeout(poll, 2_000)
          } else {
            if (state.kind === 'failed') {
              await swapApprovalContinuationClient.clear(transactionId).catch(() => {})
              if (!active) return
            }
            onError({
              message:
                signerEnd === 'expired'
                  ? 'The signing request expired. Review the Swap again.'
                  : signerEnd
                    ? 'The signing tab is unavailable. Review the Swap again.'
                    : t('swap.approveAgain'),
              approvalFailed: true
            })
          }
          return
        }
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
      signerWait.abort()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [
    phase,
    approval,
    walletId,
    accountId,
    chainId,
    preparing,
    requestKey,
    onError,
    onApprovalSubmitted,
    t
  ])

  useEffect(() => {
    if (phase !== 'review' || !completedApprovalId.current) return
    const transactionId = completedApprovalId.current
    completedApprovalId.current = null
    void swapApprovalContinuationClient.clear(transactionId).catch(() => {})
  }, [phase])

  return () => continueAfterApproval()
}
