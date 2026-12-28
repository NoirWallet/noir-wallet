import { useEffect, useState } from 'react'
import type { TransactionGraph } from '@/core/transactions/domain'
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
import type {
  OnchainResultFamily,
  OnchainTransferSubmission
} from '@/services/activity/onchain-result-adapters'

export function useStatus(input: {
  readonly submission: OnchainTransferSubmission
  readonly family: OnchainResultFamily
  readonly chainId: string
  readonly client: {
    readonly getTransferActivity: (
      graph: TransactionGraph
    ) => Promise<OnchainTransferActivity | null>
    readonly resumeBroadcast: (
      transactionId: OnchainTransferSubmission['graph']['root']['id']
    ) => Promise<OnchainTransferSubmission>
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
