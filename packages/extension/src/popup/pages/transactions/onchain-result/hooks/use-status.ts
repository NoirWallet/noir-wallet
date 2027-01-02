import { useEffect, useState } from 'react'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import { mapTransactionGraphToActivityItem } from '@/core/activity'
import {
  isBoundBroadcastTransition,
  type OnchainTransferActivity
} from '@/services/activity/onchain-transfer-activity'
import { shouldApplyOnchainTransactionStatus } from '@/services/activity/onchain-transaction-result-status'
import {
  canRetryOnchainResult,
  resolveVisibleTransactionStatus
} from '@/services/activity/onchain-transaction-result'
import type { TransferSubmission } from '@/services/chains/wallet-runtime-client'
import type { SendFamily } from '@/services/send/send-family'

export function useStatus(input: {
  readonly submission: TransferSubmission
  readonly family: SendFamily
  readonly chainId: string
  readonly client: {
    readonly getTransferActivity: (
      graph: TransactionGraph
    ) => Promise<OnchainTransferActivity | null>
    readonly resumeBroadcast: (transactionId: TransactionId) => Promise<TransferSubmission>
  }
}) {
  const [{ graph, activity }, setResult] = useState<{
    graph: TransactionGraph
    activity: OnchainTransferActivity | null
  }>({ graph: input.submission.graph, activity: null })
  const { getTransferActivity, resumeBroadcast } = input.client
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState(false)
  const status = resolveVisibleTransactionStatus(activity?.status ?? graph.root.status)
  const retryEnabled =
    status === 'signed' && canRetryOnchainResult(graph, input.family, input.chainId)

  useEffect(() => {
    if (status === 'final' || status === 'failed') return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const poll = async () => {
      try {
        const next = await getTransferActivity(graph)
        if (!active) return
        if (next) {
          setResult(current =>
            shouldApplyOnchainTransactionStatus(current.activity ?? current.graph.root, next)
              ? { graph: current.graph, activity: next }
              : current
          )
        }
      } catch (error) {
        if (active) console.error('[Transaction] Status refresh failed', error)
      }
      if (active) timer = setTimeout(poll, 2_000)
    }

    void poll()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [getTransferActivity, graph, status])

  const handleResume = async () => {
    if (!retryEnabled || resuming) return
    setResuming(true)
    setResumeError(false)
    try {
      const next = await resumeBroadcast(graph.root.id)
      if (
        !isBoundBroadcastTransition(
          mapTransactionGraphToActivityItem(graph),
          mapTransactionGraphToActivityItem(next.graph)
        )
      ) {
        throw new Error('Broadcast result does not match the signed transaction')
      }
      setResult(current =>
        shouldApplyOnchainTransactionStatus(current.activity ?? current.graph.root, next.graph.root)
          ? { graph: next.graph, activity: null }
          : current
      )
    } catch (error) {
      console.error('[Transaction] Resume failed', error)
      setResumeError(true)
    } finally {
      setResuming(false)
    }
  }

  return {
    graph,
    activity,
    status,
    retryEnabled,
    resuming,
    resumeError: retryEnabled && resumeError,
    handleResume
  }
}
