import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import type {
  VotingDiscovery,
  VotingEligibility,
  VotingProposal,
  VotingRoundStatus
} from '@/core/worker/types'
import { TimeoutError, waitForDelayOrAbort, waitForSharedPromise } from '@/lib/async-utils'
import {
  advanceVotingBallot,
  createVotingBallot,
  getVotingErrorCode,
  getVotingRoundControls,
  isVotingPause,
  parseVotingDate,
  parseVotingDiscovery,
  parseVotingEligibility,
  parseVotingProposals,
  parseVotingRoundStatus,
  VOTING_CONFIRMATION_INTERVAL_MS,
  VOTING_IDLE_TIMEOUT_MS,
  votingErrorKey,
  type VotingChoices,
  type VotingWork
} from '@/lib/voting'
import {
  clearVotingDraft,
  readVotingRecord,
  saveVotingRecord,
  votingSessionEpoch,
  type VotingRecord
} from '@/lib/voting-draft'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'

interface VotingRoundScope {
  roundId: string
  walletId: string
  accountId: string
}

export function useVotingRound({ roundId, walletId, accountId }: VotingRoundScope) {
  const { t } = useTranslation()
  const scope = useMemo(() => ({ walletId, accountId, roundId }), [walletId, accountId, roundId])
  const [round, setRound] = useState<VotingDiscovery['accepted'][number] | null>(null)
  const [proposals, setProposals] = useState<VotingProposal[]>([])
  const [eligibility, setEligibility] = useState<VotingEligibility | null>(null)
  const [status, setStatus] = useState<VotingRoundStatus | null>(null)
  const [record, setRecord] = useState<VotingRecord | null>(null)
  const choices = record?.kind === 'draft' ? record.choices : {}
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState<VotingWork | null>(null)
  const [paused, setPaused] = useState(false)
  const [readError, setReadError] = useState<MessageKey | null>(null)
  const [submissionError, setSubmissionError] = useState<MessageKey | null>(null)
  const [eligibilityError, setEligibilityError] = useState<MessageKey | null>(null)
  const refreshRequest = useRef<AbortController | null>(null)
  const submission = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    if (submission.current) return
    refreshRequest.current?.abort()
    const controller = new AbortController()
    const { signal } = controller
    refreshRequest.current = controller
    const timer = setTimeout(() => controller.abort(new TimeoutError()), VOTING_IDLE_TIMEOUT_MS)
    setLoading(true)
    setReadError(null)
    setEligibilityError(null)
    try {
      const discovery = await waitForSharedPromise(
        zcashWalletRuntimeClient
          .voting<unknown>({ walletId, accountId, action: 'discoverRounds' })
          .then(parseVotingDiscovery),
        signal
      )
      if (signal.aborted) return
      const authenticated = discovery.accepted.find(candidate => candidate.roundId === roundId)
      if (!authenticated) {
        const rejected = discovery.rejected.find(candidate => candidate.roundId === roundId)
        if (rejected?.code === 'ROUND_EXPIRED') void clearVotingDraft(scope).catch(() => {})
        throw new Error(rejected?.code ?? 'ROUND_UNAUTHENTICATED')
      }
      setRound(authenticated)

      const publicReads = Promise.allSettled([
        zcashWalletRuntimeClient
          .voting<unknown>({ ...scope, action: 'roundProposals' })
          .then(parseVotingProposals),
        zcashWalletRuntimeClient
          .voting<unknown>({ ...scope, action: 'roundStatus' })
          .then(value => parseVotingRoundStatus(value, roundId))
      ])
      const eligibilityRead = zcashWalletRuntimeClient
        .voting<unknown>({ ...scope, action: 'checkEligibility' })
        .then(parseVotingEligibility)
        .then(
          value => ({ value, error: null }),
          cause => ({ value: null, error: votingErrorKey(cause) })
        )
      const [proposalResult, statusResult] = await waitForSharedPromise(publicReads, signal)
      if (signal.aborted) return
      const latest = statusResult.status === 'fulfilled' ? statusResult.value : null
      setStatus(latest)
      if (proposalResult.status === 'fulfilled') {
        setProposals(proposalResult.value)
        setRecord(null)
        const restored = await waitForSharedPromise(
          readVotingRecord(scope, proposalResult.value),
          signal
        )
        if (signal.aborted) return
        if (
          latest &&
          latest.phase !== 'expired' &&
          parseVotingDate(authenticated.endsAt).getTime() > Date.now()
        ) {
          setRecord(restored)
        }
      } else {
        setProposals([])
      }
      if (statusResult.status === 'rejected') {
        setReadError(
          isVotingPause(statusResult.reason) ? 'voting.paused' : votingErrorKey(statusResult.reason)
        )
      } else if (proposalResult.status === 'rejected')
        setReadError(votingErrorKey(proposalResult.reason))

      const result = await waitForSharedPromise(eligibilityRead, signal)
      if (signal.aborted) return
      setEligibility(result.value)
      setEligibilityError(result.error)
    } catch (cause) {
      if (
        refreshRequest.current !== controller ||
        (signal.aborted && !(cause instanceof TimeoutError))
      )
        return
      if (isVotingPause(cause)) {
        setReadError('voting.paused')
        return
      }
      setReadError(votingErrorKey(cause))
      setRound(null)
      setStatus(null)
    } finally {
      clearTimeout(timer)
      if (refreshRequest.current === controller) {
        refreshRequest.current = null
        if (!signal.aborted || signal.reason instanceof TimeoutError) setLoading(false)
      }
    }
  }, [walletId, accountId, roundId, scope])

  const advance = useCallback(
    (signal: AbortSignal, draft: VotingChoices | null, tracking: boolean) =>
      advanceVotingBallot({
        ...scope,
        decisions: draft && createVotingBallot(proposals, draft),
        tracking,
        signal,
        t,
        onProgress: work => {
          if (!tracking && !signal.aborted) setWorking(work)
        },
        onStatus: setStatus,
        request: async (input, report, requestSignal) => {
          const send = () =>
            zcashWalletRuntimeClient.voting<unknown>({ ...scope, ...input }, report, requestSignal)
          if (input.action !== 'submitBallot' && input.action !== 'submitDelegation') return send()
          const epoch = await votingSessionEpoch(scope.walletId)
          requestSignal.throwIfAborted()
          try {
            const result = await send()
            if (input.action === 'submitBallot' && draft) {
              const saved = { kind: 'saved', choices: draft } as const
              if (!requestSignal.aborted) setRecord(saved)
              await saveVotingRecord(scope, proposals, saved, epoch).catch(() => {})
            }
            return result
          } catch (error) {
            if (getVotingErrorCode(error) === 'VOTING_POWER_ALREADY_USED') {
              await saveVotingRecord(scope, proposals, { kind: 'used' }, epoch).catch(() => {})
            }
            throw error
          }
        }
      }),
    [scope, proposals, t]
  )

  const perform = useCallback(
    async (draft: VotingChoices | null) => {
      if (submission.current || refreshRequest.current) return
      const controller = new AbortController()
      const { signal } = controller
      submission.current = controller
      setWorking({ message: t('voting.checkingVote') })
      setPaused(false)
      setSubmissionError(null)
      try {
        await advance(signal, draft, false)
      } catch (cause) {
        if (signal.aborted) return
        if (isVotingPause(cause)) {
          setPaused(true)
        } else {
          setSubmissionError(votingErrorKey(cause))
        }
      } finally {
        if (submission.current === controller) submission.current = null
        if (!signal.aborted) setWorking(null)
      }
    },
    [advance, t]
  )

  useEffect(() => {
    void refresh()
    return () => {
      refreshRequest.current?.abort()
      submission.current?.abort()
    }
  }, [refresh])

  const busy = loading || working !== null
  const powerAlreadyUsed = submissionError === 'voting.powerAlreadyUsed'
  const controls = getVotingRoundControls({
    round,
    status,
    eligibility,
    proposals,
    choices,
    paused,
    submissionFailed: submissionError !== null,
    submissionRejected: submissionError === 'voting.submissionRejected' || powerAlreadyUsed
  })
  const { autoResume, footerAction, tracking, closed } = controls

  useEffect(() => {
    if (closed) {
      setRecord(null)
      void clearVotingDraft(scope).catch(() => {})
      return
    }
    if (!round) return
    const endsAt = parseVotingDate(round.endsAt).getTime()
    if (!Number.isFinite(endsAt)) return
    let timer: ReturnType<typeof setTimeout>
    const checkExpiry = () => {
      const remaining = endsAt - Date.now()
      if (remaining <= 0) setRecord(null)
      else timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647))
    }
    checkExpiry()
    return () => clearTimeout(timer)
  }, [scope, closed, round])

  useEffect(() => {
    if (!busy && autoResume) void perform(null)
  }, [busy, autoResume, perform])

  useEffect(() => {
    if (busy || !tracking) return
    const controller = new AbortController()
    const { signal } = controller
    const track = async () => {
      while (!signal.aborted) {
        await advance(signal, null, true).catch(() => {})
        await waitForDelayOrAbort(VOTING_CONFIRMATION_INTERVAL_MS, signal)
      }
    }
    void track()
    return () => controller.abort()
  }, [advance, busy, tracking])

  const choose = (proposalId: number, choice: number | 'skip') => {
    if (busy || !controls.canChoose) return
    const updated = { kind: 'draft', choices: { ...choices, [proposalId]: choice } } as const
    setRecord(updated)
    void saveVotingRecord(scope, proposals, updated).catch(() => {})
  }

  const runFooterAction = () => {
    if (controls.canSubmit) void perform(choices)
    else if (footerAction?.kind === 'resume') void perform(null)
  }

  return {
    round,
    proposals,
    eligibility,
    status,
    choices,
    savedChoices: record?.kind === 'saved' ? record.choices : {},
    choose,
    loading,
    working,
    paused,
    busy,
    readPaused: readError === 'voting.paused',
    readError: readError && t(readError),
    eligibilityError: eligibilityError && t(eligibilityError),
    registrationStatus:
      powerAlreadyUsed || (controls.registrationRejected && record?.kind === 'used')
        ? t('voting.powerAlreadyUsed')
        : controls.registrationRejected && !submissionError
          ? t('voting.unverified')
          : null,
    submissionError: submissionError && !powerAlreadyUsed ? t(submissionError) : null,
    refresh,
    controls,
    runFooterAction
  }
}
