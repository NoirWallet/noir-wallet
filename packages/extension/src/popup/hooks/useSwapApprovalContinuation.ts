import { getChainAdapter } from '@/services/chains'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import type {
  SubmittedSwapApproval as RecordedSwapApproval,
  SwapApprovalContinuation,
  SwapApprovalIntent,
  SwapApprovalReview
} from '@/core/swap/swap-approval-types'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { RheaSwapQuoteView } from '@/services/swap/rhea'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import {
  waitForHardwareSignSurfaceEnd,
  type PendingHardwareSignSurface
} from '@/lib/hardware/sign-launcher'
import { isRetryableSwapRead } from '@/services/swap/rhea/rhea-swap-client'
import {
  continueSubmittedSwapApproval,
  getSubmittedSwapApprovalChainId,
  hasSubmittedSwapApprovalAllowance,
  readSubmittedSwapApprovalStatus,
  reconcileSwapApproval,
  restoreSwapApproval,
  swapApprovalContinuationClient
} from '@/services/swap/swap-approval-continuation-client'

const evmAdapter = getChainAdapter('evm')

export interface SubmittedSwapApproval extends RecordedSwapApproval {
  readonly signer?: PendingHardwareSignSurface
}

export type SwapApprovalError = { readonly message: string; readonly approvalFailed: boolean }

export function useApprovalRestore(
  network: SwapApprovalContinuation['network'],
  walletId: string | null,
  accountId: string | null,
  purpose: Parameters<typeof restoreSwapApproval>[2],
  patch: (update: { quoteError: string }) => void
) {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const transactionId = params.get('resumeApproval')
  const [restore, setRestore] = useState<Awaited<ReturnType<typeof restoreSwapApproval>>>(null)
  const restoredId = useRef<string | null>(null)
  useEffect(() => {
    if (!transactionId) {
      setRestore(null)
      restoredId.current = null
      return
    }
    let cancelled = false
    void restoreSwapApproval(transactionId, { network, walletId, accountId }, purpose)
      .then(result => {
        if (!cancelled) setRestore(result)
      })
      .catch(() => {
        if (cancelled) return
        setRestore(null)
        patch({ quoteError: t('swap.resumeFailed') })
      })
    return () => {
      cancelled = true
    }
  }, [transactionId, network, walletId, accountId, purpose, patch, t])
  return { restore, restoredId }
}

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
          const state = await reconcileSwapApproval({
            signerEnded: () => signerEnd !== undefined,
            signal: signerWait.signal,
            readGraph,
            rejectTransfer: () => evmAdapter.transaction.reject(transactionId),
            hasUnsignedRequest: async () =>
              (await evmAdapter.transaction.getExternalSigningRequest(transactionId)) !== null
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
