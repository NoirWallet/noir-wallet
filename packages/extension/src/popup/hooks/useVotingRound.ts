import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BallotDecision,
  VotingDiscovery,
  VotingEligibility,
  VotingProposal,
  VotingRoundStatus
} from '@/core/worker/types'
import {
  advanceVotingBallot,
  hasSavedVotingBallot,
  isVotingTerminal,
  parseVotingDate,
  parseVotingDiscovery,
  parseVotingEligibility,
  parseVotingProposals,
  parseVotingRoundStatus,
  votingErrorMessage,
  type VotingChoices
} from '@/lib/voting'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'

interface VotingRoundScope {
  roundId: string
  walletId: string
  accountId: string
}

export function useVotingRound({ roundId, walletId, accountId }: VotingRoundScope) {
  const [round, setRound] = useState<VotingDiscovery['accepted'][number] | null>(null)
  const [proposals, setProposals] = useState<VotingProposal[]>([])
  const [eligibility, setEligibility] = useState<VotingEligibility | null>(null)
  const [status, setStatus] = useState<VotingRoundStatus | null>(null)
  const [choices, setChoices] = useState<VotingChoices>({})
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const [eligibilityError, setEligibilityError] = useState<string | null>(null)
  const refreshRequest = useRef<AbortController | null>(null)
  const submission = useRef<AbortController | null>(null)
  const roster = useRef('')

  const readRoundStatus = useCallback(
    () =>
      zcashWalletRuntimeClient
        .voting<unknown>({ walletId, accountId, roundId, action: 'roundStatus' })
        .then(parseVotingRoundStatus),
    [walletId, accountId, roundId]
  )

  const refresh = useCallback(async () => {
    if (submission.current) return
    refreshRequest.current?.abort()
    const controller = new AbortController()
    const { signal } = controller
    refreshRequest.current = controller
    const scope = { walletId, accountId, roundId }
    setLoading(true)
    setReadError(null)
    setEligibilityError(null)
    try {
      const discovery = await zcashWalletRuntimeClient
        .voting<unknown>({ walletId, accountId, action: 'discoverRounds' })
        .then(parseVotingDiscovery)
      if (signal.aborted) return
      const authenticated = discovery.accepted.find(candidate => candidate.roundId === roundId)
      if (!authenticated) throw new Error('ROUND_UNAUTHENTICATED')
      setRound(authenticated)

      const publicReads = Promise.allSettled([
        zcashWalletRuntimeClient
          .voting<unknown>({ ...scope, action: 'roundProposals' })
          .then(parseVotingProposals),
        readRoundStatus()
      ])
      const eligibilityRead = zcashWalletRuntimeClient
        .voting<unknown>({ ...scope, action: 'checkEligibility' })
        .then(parseVotingEligibility)
        .then(
          value => ({ value, error: null }),
          cause => ({ value: null, error: votingErrorMessage(cause) })
        )
      const [proposalResult, statusResult] = await publicReads
      if (signal.aborted) return
      if (proposalResult.status === 'fulfilled') {
        const fingerprint = JSON.stringify(proposalResult.value)
        if (roster.current && roster.current !== fingerprint) setChoices({})
        roster.current = fingerprint
        setProposals(proposalResult.value)
      } else {
        setProposals([])
      }
      setStatus(statusResult.status === 'fulfilled' ? statusResult.value : null)
      if (statusResult.status === 'rejected') setReadError(votingErrorMessage(statusResult.reason))
      else if (proposalResult.status === 'rejected')
        setReadError(votingErrorMessage(proposalResult.reason))

      const result = await eligibilityRead
      if (signal.aborted) return
      setEligibility(result.value)
      setEligibilityError(result.error)
    } catch (cause) {
      if (signal.aborted) return
      setReadError(votingErrorMessage(cause))
      setRound(null)
      setStatus(null)
    } finally {
      if (refreshRequest.current === controller) refreshRequest.current = null
      if (!signal.aborted) setLoading(false)
    }
  }, [walletId, accountId, roundId, readRoundStatus])

  const perform = useCallback(
    async (createBallot: (() => readonly BallotDecision[]) | null) => {
      if (submission.current || refreshRequest.current) return
      const controller = new AbortController()
      const { signal } = controller
      submission.current = controller
      const showProgress = (message: string) => {
        if (!signal.aborted) setWorking(message)
      }
      showProgress('Checking vote…')
      setSubmissionError(null)
      try {
        await advanceVotingBallot({
          roundId,
          decisions: createBallot?.() ?? null,
          signal,
          onProgress: showProgress,
          onStatus: setStatus,
          request: input =>
            zcashWalletRuntimeClient.voting<unknown>(
              { walletId, accountId, ...input },
              showProgress
            )
        })
      } catch (cause) {
        if (signal.aborted) return
        const latest = await readRoundStatus().catch(() => null)
        if (signal.aborted) return
        if (latest) setStatus(latest)
        if (latest?.phase !== 'shares_confirmed') setSubmissionError(votingErrorMessage(cause))
      } finally {
        if (submission.current === controller) submission.current = null
        if (!signal.aborted) setWorking(null)
      }
    },
    [walletId, accountId, roundId, readRoundStatus]
  )

  useEffect(() => {
    void refresh()
    return () => {
      refreshRequest.current?.abort()
      submission.current?.abort()
    }
  }, [refresh])

  const phase = status?.phase
  const complete = phase === 'shares_confirmed'
  const savedBallot = status !== null && hasSavedVotingBallot(status)
  const submitted =
    complete || savedBallot || phase === 'vote_pending' || phase === 'vote_confirmed'
  const closed =
    phase === 'expired' || (round !== null && parseVotingDate(round.endsAt).getTime() <= Date.now())
  const recovering = phase === 'delegation_pending' || (!complete && submitted)
  const canAct = !!round && !!status && !closed && !isVotingTerminal(phase)
  const canRecover = canAct && recovering
  const canChoose = canAct && !submitted && !!eligibility?.eligible && proposals.length > 0
  const busy = loading || working !== null

  useEffect(() => {
    if (!busy && canRecover && savedBallot && !submissionError) void perform(null)
  }, [busy, canRecover, savedBallot, submissionError, perform])

  return {
    round,
    proposals,
    eligibility,
    status,
    choices,
    setChoices,
    loading,
    working,
    busy,
    readError,
    eligibilityError,
    submissionError,
    refresh,
    perform,
    complete,
    submitted,
    closed,
    recovering,
    canChoose,
    canRecover,
    savedBallot
  }
}
