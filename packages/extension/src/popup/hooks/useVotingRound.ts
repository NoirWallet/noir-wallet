import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import type {
  VotingDiscovery,
  VotingEligibility,
  VotingErrorCode,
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
  reviewVotingChoices,
  toggleVotingChoice,
  VOTING_CONFIRMATION_INTERVAL_MS,
  VOTING_IDLE_TIMEOUT_MS,
  votingErrorKey,
  votingSubmissionStage,
  type VotingChoices,
  type VotingWork
} from '@/lib/voting'
import {
  activeVotingEpoch,
  clearVotingDraft,
  readVotingRecord,
  saveVotingRecord,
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
  const [proposalDescriptions, setProposalDescriptions] = useState<
    VotingDiscovery['display'][number]['proposalDescriptions']
  >([])
  const [epoch, setEpoch] = useState<string | null>(null)
  const [review, setReview] = useState<{ choices: VotingChoices } | null>(null)
  const [eligibility, setEligibility] = useState<VotingEligibility | null>(null)
  const [status, setStatus] = useState<VotingRoundStatus | null>(null)
  const [record, setRecord] = useState<VotingRecord | null>(null)
  const choices = record?.kind === 'draft' ? record.choices : {}
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState<VotingWork | null>(null)
  const [paused, setPaused] = useState(false)
  const [readError, setReadError] = useState<MessageKey | null>(null)
  const [submissionError, setSubmissionError] = useState<MessageKey | null>(null)
  const [errorCode, setErrorCode] = useState<VotingErrorCode>()
  const [stage, setStage] = useState<VotingWork['stage']>('preparing')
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
    setReview(null)
    setErrorCode(undefined)
    setSubmissionError(null)
    setPaused(false)
    setEpoch(null)
    setWorking(null)
    setRecord(null)
    setStatus(null)
    setEligibility(null)
    setProposalDescriptions([])
    setReadError(null)
    setEligibilityError(null)
    try {
      const [discovery, currentEpoch] = await waitForSharedPromise(
        Promise.all([
          zcashWalletRuntimeClient
            .voting<unknown>({ walletId, accountId, action: 'discoverRounds' })
            .then(parseVotingDiscovery),
          activeVotingEpoch(scope)
        ]),
        signal
      )
      if (signal.aborted) return
      if (!currentEpoch) throw new Error('RECOVERY_CONFLICT')
      const authenticated = discovery.accepted.find(candidate => candidate.roundId === roundId)
      if (!authenticated) {
        const rejected = discovery.rejected.find(candidate => candidate.roundId === roundId)
        if (rejected?.code === 'ROUND_EXPIRED') void clearVotingDraft(scope).catch(() => {})
        throw new Error(rejected?.code ?? 'ROUND_UNAUTHENTICATED')
      }
      setRound(authenticated)
      const descriptions =
        discovery.display.find(item => item.roundId === roundId)?.proposalDescriptions ?? []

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
        .then(value => {
          const result = parseVotingEligibility(value)
          if (result.roundId !== roundId) throw new Error('RECOVERY_CONFLICT')
          return result
        })
        .then(
          value => ({ value, error: null }),
          cause => ({ value: null, error: votingErrorKey(cause) })
        )
      const [proposalResult, statusResult] = await waitForSharedPromise(publicReads, signal)
      if (signal.aborted) return
      const latest = statusResult.status === 'fulfilled' ? statusResult.value : null
      setStatus(latest)
      setStage(votingSubmissionStage(latest))
      if (proposalResult.status === 'fulfilled') {
        if (
          proposalResult.value.length !== authenticated.proposalCount ||
          descriptions.some(
            description =>
              !proposalResult.value.some(proposal => proposal.proposalId === description.proposalId)
          )
        )
          throw new Error('RECOVERY_CONFLICT')
        setProposalDescriptions(descriptions)
        setProposals(proposalResult.value)
        const restored = await waitForSharedPromise(
          readVotingRecord(scope, proposalResult.value, currentEpoch),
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
      setEpoch(currentEpoch)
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
    (signal: AbortSignal, draft: VotingChoices | null, tracking: boolean) => {
      let verifiedRoster = false
      return advanceVotingBallot({
        ...scope,
        decisions: draft && createVotingBallot(proposals, draft),
        tracking,
        signal,
        t,
        onProgress: work => {
          if (!tracking && !signal.aborted) {
            setWorking(work)
            setStage(work.stage)
          }
        },
        onStatus: setStatus,
        request: async (input, report, requestSignal) => {
          const send = () =>
            zcashWalletRuntimeClient.voting<unknown>({ ...scope, ...input }, report, requestSignal)
          if (
            draft &&
            input.action !== 'roundStatus' &&
            (!verifiedRoster || input.action === 'submitBallot')
          ) {
            const roster = await zcashWalletRuntimeClient
              .voting<unknown>({ ...scope, action: 'roundProposals' }, undefined, requestSignal)
              .then(parseVotingProposals)
            requestSignal.throwIfAborted()
            if (JSON.stringify(roster) !== JSON.stringify(proposals))
              throw new Error('RECOVERY_CONFLICT')
            verifiedRoster = true
          }
          if (!epoch || (await activeVotingEpoch(scope)) !== epoch)
            throw new Error('RECOVERY_CONFLICT')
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
      })
    },
    [scope, proposals, epoch, t]
  )

  const perform = useCallback(
    async (draft: VotingChoices | null) => {
      if (submission.current || refreshRequest.current) return
      const controller = new AbortController()
      const { signal } = controller
      submission.current = controller
      setReview(null)
      setErrorCode(undefined)
      setWorking({ stage, message: t('voting.checkingVote') })
      setPaused(false)
      setSubmissionError(null)
      try {
        await advance(signal, draft, false)
      } catch (cause) {
        if (signal.aborted) return
        setErrorCode(getVotingErrorCode(cause))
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
    [advance, stage, t]
  )

  useEffect(() => {
    void refresh()
    return () => {
      refreshRequest.current?.abort()
      submission.current?.abort()
      submission.current = null
    }
  }, [refresh])

  const busy = loading || working !== null
  const powerAlreadyUsed = errorCode === 'VOTING_POWER_ALREADY_USED' || record?.kind === 'used'
  const controls = getVotingRoundControls({
    round,
    status,
    eligibility,
    proposals,
    choices,
    paused,
    submissionFailed: submissionError !== null,
    submissionRejected: errorCode === 'SUBMISSION_REJECTED' || powerAlreadyUsed
  })
  const { autoResume, tracking, closed } = controls
  const savedConflict = record?.kind === 'saved' && !controls.submitted && !working && !closed

  useEffect(() => {
    if (closed) {
      setRecord(null)
      setReview(null)
      void clearVotingDraft(scope).catch(() => {})
      return
    }
    if (!round) return
    const endsAt = parseVotingDate(round.endsAt).getTime()
    if (!Number.isFinite(endsAt)) return
    let timer: ReturnType<typeof setTimeout>
    const checkExpiry = () => {
      const remaining = endsAt - Date.now()
      if (remaining <= 0) {
        setReview(null)
        setRecord(null)
      } else timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647))
    }
    checkExpiry()
    return () => clearTimeout(timer)
  }, [scope, closed, round])

  useEffect(() => {
    if (!busy && epoch && autoResume) void perform(null)
  }, [busy, epoch, autoResume, perform])

  useEffect(() => {
    if (busy || !epoch || !tracking) return
    const controller = new AbortController()
    const { signal } = controller
    const track = async () => {
      while (!signal.aborted) {
        try {
          await advance(signal, null, true)
        } catch (cause) {
          if (getVotingErrorCode(cause) === 'RECOVERY_CONFLICT') return
        }
        await waitForDelayOrAbort(VOTING_CONFIRMATION_INTERVAL_MS, signal)
      }
    }
    void track()
    return () => controller.abort()
  }, [advance, busy, epoch, tracking])

  const canEdit =
    !busy &&
    !!epoch &&
    controls.canChoose &&
    !powerAlreadyUsed &&
    !savedConflict &&
    errorCode !== 'RECOVERY_CONFLICT'
  const choose = (proposalId: number, choice: number) => {
    if (!canEdit || !epoch || review) return
    const updated = {
      kind: 'draft',
      choices: toggleVotingChoice(proposals, choices, proposalId, choice)
    } as const
    setRecord(updated)
    void saveVotingRecord(scope, proposals, updated, epoch).catch(() => {})
  }

  const openReview = () => {
    if (!canEdit || !controls.canSubmit || submissionError || paused) return
    setReview({ choices: reviewVotingChoices(proposals, choices) })
  }
  const editAnswers = () => {
    if (!canEdit) return
    setReview(null)
    setPaused(false)
    setSubmissionError(null)
    setErrorCode(undefined)
  }
  const submitReview = () => {
    if (!review || !canEdit || !controls.canSubmit || !round) return
    if (
      parseVotingDate(round.endsAt).getTime() <= Date.now() ||
      JSON.stringify(review.choices) !== JSON.stringify(reviewVotingChoices(proposals, choices))
    ) {
      setReview(null)
      return
    }
    void perform(review.choices)
  }
  const retry = () => {
    if (busy || powerAlreadyUsed) return
    if (savedConflict || errorCode === 'RECOVERY_CONFLICT' || controls.registrationRejected)
      return refresh()
    if (controls.submitted || status?.phase === 'delegation_pending') return perform(null)
    return refresh()
  }

  return {
    round,
    proposals,
    proposalDescriptions,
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
    powerAlreadyUsed,
    submissionError: savedConflict
      ? t('voting.recoveryConflict')
      : submissionError && !powerAlreadyUsed
        ? t(submissionError)
        : null,
    refresh,
    controls,
    review,
    openReview,
    editAnswers,
    submitReview,
    retry,
    stage,
    errorCode: savedConflict ? ('RECOVERY_CONFLICT' as const) : errorCode,
    canEdit,
    showSubmission:
      !!working ||
      paused ||
      !!submissionError ||
      controls.submitted ||
      controls.registrationRejected ||
      powerAlreadyUsed ||
      savedConflict
  }
}
