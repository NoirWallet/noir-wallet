import { english, type Translator } from '@/i18n/translator'
import {
  InFlightRequests,
  TimeoutError,
  waitForDelayOrAbort,
  waitForSharedPromise
} from '@/lib/async-utils'
import type { BallotDecision, VotingRoundStatus } from '@/core/worker/types'
import {
  isForegroundComplete,
  needsVotingTracking,
  isVotingTerminal,
  isVotePending,
  hasVotingBallot,
  canRetryRegistration,
  nextVotingAction,
  votingActionProgress,
  parseVotingRoundStatus,
  votingProgressLabels,
  votingSubmissionStage,
  type VotingProgress,
  type VotingSubmissionAction,
  type VotingWork
} from '@/core/zcash/voting'

type VotingSubmissionRequest = (VotingSubmissionAction | { action: 'roundStatus' }) & {
  roundId: string
}

export const VOTING_CONFIRMATION_INTERVAL_MS = 15_000
export const VOTING_IDLE_TIMEOUT_MS = 120_000
const votingRequests = new InFlightRequests<unknown>()

export async function advanceVotingBallot({
  roundId,
  walletId,
  accountId,
  decisions,
  retryRejected = false,
  tracking = false,
  request,
  onProgress,
  onStatus,
  t = english,
  signal: parentSignal
}: {
  roundId: string
  walletId?: string
  accountId?: string
  decisions: readonly BallotDecision[] | null
  retryRejected?: boolean
  tracking?: boolean
  request: (
    input: VotingSubmissionRequest,
    report: (progress: VotingProgress) => void,
    signal: AbortSignal
  ) => Promise<unknown>
  onProgress: (work: VotingWork) => void
  onStatus: (status: VotingRoundStatus) => void
  t?: Translator
  signal?: AbortSignal
}): Promise<VotingRoundStatus> {
  parentSignal?.throwIfAborted()
  const controller = new AbortController()
  const { signal } = controller
  const abort = () => controller.abort(parentSignal?.reason)
  parentSignal?.addEventListener('abort', abort, { once: true })
  const scope = JSON.stringify([walletId, accountId, roundId])
  const milestones = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const markProgress = (milestone: string) => {
    if (milestones.has(milestone)) return
    milestones.add(milestone)
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(new TimeoutError()), VOTING_IDLE_TIMEOUT_MS)
  }
  let stage: VotingWork['stage'] = 'preparing'
  const report = (progress: VotingProgress) => {
    if (signal.aborted) return
    markProgress(progress.stage === 'vote-proof' ? `proof:${progress.proof}` : progress.stage)
    const message = t(votingProgressLabels[progress.stage])
    if (progress.stage === 'vote-proof' || progress.stage === 'deliver-shares') stage = 'casting'
    else if (
      progress.stage === 'confirm-immediate' ||
      (progress.stage === 'confirm' && stage !== 'preparing')
    )
      stage = 'finalizing'
    else if (progress.stage === 'broadcast' && stage !== 'preparing') stage = 'casting'
    else if (progress.stage === 'tree-sync' || progress.stage === 'delegation-proof')
      stage = 'preparing'
    if (progress.stage === 'vote-proof' && progress.proof > 0) {
      onProgress({ stage, message, count: progress.proof, total: progress.total })
    } else {
      onProgress({ stage, message })
    }
  }
  const send = (input: VotingSubmissionRequest) => {
    signal.throwIfAborted()
    const key = input.action === 'roundStatus' ? `${scope}:status` : scope
    const pending = votingRequests.get(key)
    if (pending && input.action !== 'roundStatus') throw new TimeoutError()
    const operation =
      pending ??
      votingRequests.start([key], () => {
        signal.throwIfAborted()
        return request(input, report, signal)
      })
    return waitForSharedPromise(operation, signal)
  }
  const readStatus = async () => {
    const status = parseVotingRoundStatus(await send({ action: 'roundStatus', roundId }), roundId)
    signal.throwIfAborted()
    markProgress(JSON.stringify(status))
    onStatus(status)
    return status
  }
  try {
    markProgress('start')
    const outstanding = votingRequests.get(scope)
    let status = await readStatus()
    if (outstanding) {
      if (votingRequests.get(scope)) {
        if (isForegroundComplete(status)) return status
        throw new TimeoutError()
      }
      status = await readStatus()
    }
    if (tracking) {
      if (!needsVotingTracking(status)) return status
      await send({ action: 'resumeRound', roundId })
      return await readStatus()
    }
    let pendingDecisions = decisions
    if (
      retryRejected &&
      (!decisions?.some(decision => decision.kind === 'choice') || !canRetryRegistration(status))
    ) {
      throw new Error('RECOVERY_CONFLICT')
    }
    while (true) {
      signal.throwIfAborted()
      if (hasVotingBallot(status)) pendingDecisions = null
      if (status.phase === 'round_rejected' && !retryRejected && pendingDecisions)
        throw new Error('SUBMISSION_REJECTED')
      const step: VotingSubmissionAction | null = retryRejected
        ? { action: 'submitDelegation', retryRejected: true }
        : nextVotingAction(status, pendingDecisions)
      retryRejected = false
      if (!step) return status

      const message = t(votingActionProgress(step.action, status))
      stage = votingSubmissionStage(status)
      if (step.action === 'submitDelegation' && status.totalBundles > 0) {
        onProgress({ stage, message, count: status.completedBundles, total: status.totalBundles })
      } else if (status.phase === 'vote_pending' && status.totalVotes > 0) {
        onProgress({ stage, message, count: status.confirmedVotes, total: status.totalVotes })
      } else {
        onProgress({ stage, message })
      }
      try {
        await send({ ...step, roundId })
      } catch (cause) {
        signal.throwIfAborted()
        const latest = await readStatus().catch(() => null)
        signal.throwIfAborted()
        if (latest && isForegroundComplete(latest)) return latest
        throw cause
      }
      const next = await readStatus()
      if (isForegroundComplete(next)) return next
      if (next.phase === 'round_rejected') throw new Error('SUBMISSION_REJECTED')
      if (
        step.action === 'submitBallot' &&
        next.totalVotes === 0 &&
        !isVotingTerminal(next.phase)
      ) {
        throw new Error('SUBMISSION_UNKNOWN')
      }
      if (next.phase === status.phase && next.nextAction === status.nextAction) {
        if (
          step.action === 'submitDelegation' &&
          next.completedBundles <= status.completedBundles
        ) {
          throw new Error('SUBMISSION_UNKNOWN')
        }
        if (next.phase !== 'delegation_pending' && !isVotePending(next.phase))
          throw new Error('SUBMISSION_UNKNOWN')
        await waitForDelayOrAbort(VOTING_CONFIRMATION_INTERVAL_MS, signal)
      }
      status = next
    }
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', abort)
    controller.abort()
  }
}
