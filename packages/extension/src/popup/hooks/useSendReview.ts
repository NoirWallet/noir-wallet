import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { TransactionId } from '@/core/transactions/domain'
import { LatestAttempt } from '@/lib/async-utils'
import type {
  ExternalSignatureRequired,
  TransferReview,
  TransferSubmission
} from '@/services/chains/wallet-runtime-client'
import {
  approveWalletTransfer,
  finishExternalSend,
  handoffWalletConfirm,
  isWalletPopupHandoff
} from '@/popup/lib/wallet-signing'

type SendApproval = {
  hosted: boolean
  onSubmitted: (submission: TransferSubmission) => void
} & (
  | { external?: undefined; send: () => Promise<TransferSubmission> }
  | {
      external: Parameters<typeof finishExternalSend>[0]
      send: () => Promise<TransferSubmission | ExternalSignatureRequired>
    }
)

export function useSendReview<Prepared extends { readonly value: TransferReview }>(
  reject: (id: TransactionId) => Promise<unknown>,
  scope: string
) {
  const [review, setReview] = useState<Prepared | null>(null)
  const [preparation, setPreparation] = useState<'prepare' | 'reprice' | null>(null)
  const [approving, setApproving] = useState(false)
  const submitting = useRef(false)
  const pending = useRef<Prepared | null>(null)
  const [attempts] = useState(() => new LatestAttempt())

  const discard = useCallback(
    async (value: Prepared['value']) => {
      await reject(value.graph.root.id).catch(() => {})
    },
    [reject]
  )

  const release = useCallback(() => {
    attempts.invalidate()
    const current = pending.current
    pending.current = null
    if (current) return discard(current.value)
  }, [attempts, discard])

  useLayoutEffect(() => {
    setReview(null)
    setPreparation(null)
    return () => {
      void release()
    }
  }, [release, scope])

  const closeReview = useCallback(async () => {
    setPreparation(null)
    setReview(null)
    await release()
  }, [release])

  const beginPreparation = (mode: 'prepare' | 'reprice' = 'prepare') => {
    const id = attempts.begin()
    setPreparation(mode)
    const isCurrent = () => attempts.isCurrent(id)
    return {
      isCurrent,
      releasePrevious: async (current: Prepared, policy: 'required' | 'best-effort') => {
        if (!isCurrent() || pending.current !== current) return false
        pending.current = null
        try {
          await reject(current.value.graph.root.id)
        } catch (error) {
          if (policy === 'required') {
            if (isCurrent()) pending.current = current
            else await discard(current.value)
            throw error
          }
        }
        return isCurrent()
      },
      finish: () => {
        if (isCurrent()) setPreparation(null)
      },
      publish: (next: Prepared) => {
        if (!isCurrent()) return void discard(next.value)
        pending.current = next
        setReview(next)
      }
    }
  }

  const forget = (current: Prepared) => {
    if (pending.current === current) pending.current = null
    setReview(previous => (previous === current ? null : previous))
  }

  const approve = async (current: Prepared, input: SendApproval) => {
    if (pending.current !== current || submitting.current || preparation) return
    submitting.current = true
    setApproving(true)
    try {
      if (input.external) {
        if (await handoffWalletConfirm(input.hosted)) {
          if (pending.current === current) await closeReview()
          return
        }
        if (pending.current !== current) return
        const submission = await input.send()
        forget(current)
        const result =
          submission.status === 'external-signature-required'
            ? await finishExternalSend(input.external, submission.transactionId, reject)
            : submission
        if (result) input.onSubmitted(result)
      } else {
        const submission = await approveWalletTransfer(input.hosted, () =>
          pending.current === current ? input.send() : Promise.resolve(null)
        )
        if (!submission) return
        forget(current)
        input.onSubmitted(submission)
      }
    } catch (error) {
      if (!isWalletPopupHandoff(error)) throw error
    } finally {
      submitting.current = false
      setApproving(false)
    }
  }

  return {
    review,
    beginPreparation,
    closeReview,
    discard,
    forget,
    approve,
    preparing: preparation === 'prepare',
    updatingFee: preparation === 'reprice',
    approving,
    setApproving
  }
}
