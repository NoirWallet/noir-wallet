import { useEffect, useState } from 'react'
import type { TransactionGraph } from '@/core/transactions/domain'
import type { OnchainTransferActivity } from '@/services/activity/onchain-transfer-activity'
import { shouldApplyOnchainTransactionStatus } from '@/services/activity/onchain-transaction-result-status'
import { resolveVisibleTransactionStatus } from '@/services/activity/onchain-transaction-result'
import type { OnchainTransferSubmission } from '@/services/activity/onchain-result-adapters'

export function useStatus(input: {
  readonly submission: OnchainTransferSubmission
  readonly client: {
    readonly getTransferActivity: (
      graph: TransactionGraph
    ) => Promise<OnchainTransferActivity | null>
    readonly resumeBroadcast: (
      transactionId: OnchainTransferSubmission['graph']['root']['id']
    ) => Promise<OnchainTransferSubmission>
  }
}) {
  const [graph, setGraph] = useState(input.submission.graph)
  const { getTransferActivity, resumeBroadcast } = input.client
  const [activity, setActivity] = useState<OnchainTransferActivity | null>(null)
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState(false)
  const initialStatus =
    input.submission.status === 'signed-pending-broadcast'
      ? 'signed'
      : input.submission.graph.root.status
  const status = resolveVisibleTransactionStatus(activity?.status ?? initialStatus)

  useEffect(() => {
    if (status === 'final' || status === 'failed' || status === 'signed') return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const poll = async () => {
      try {
        const next = await getTransferActivity(graph)
        if (!active) return
        if (next) {
          setActivity(current => {
            const currentSnapshot = current ?? {
              status: graph.root.status,
              updatedAt: graph.root.updatedAt
            }
            return shouldApplyOnchainTransactionStatus(currentSnapshot, next) ? next : current
          })
          if (next.status === 'final' || next.status === 'failed') return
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
    setResuming(true)
    setResumeError(false)
    try {
      const next = await resumeBroadcast(graph.root.id)
      setGraph(next.graph)
      if (next.status === 'broadcast') {
        setActivity({ status: 'broadcast', updatedAt: Date.now() })
      }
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
    resuming,
    resumeError,
    handleResume
  }
}
