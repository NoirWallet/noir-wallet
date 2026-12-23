import { ZEC_DECIMALS } from '@/config/wallet'
import { english, type MessageKey, type Translator } from '@/i18n/translator'
import {
  InFlightRequests,
  TimeoutError,
  waitForDelayOrAbort,
  waitForSharedPromise
} from './async-utils'
import { formatBaseUnitAmount } from './number-format'
import type {
  BallotDecision,
  VotingDiscovery,
  VotingEligibility,
  VotingErrorCode,
  VotingProposal,
  VotingRoundPhase,
  VotingRoundStatus
} from '@/core/worker/types'

const votingProgressLabels = {
  'tree-sync': 'voting.syncingTree',
  'delegation-proof': 'voting.generatingPowerProof',
  'vote-proof': 'voting.generatingProofs',
  broadcast: 'voting.broadcasting',
  'deliver-shares': 'voting.deliveringShares',
  'confirm-immediate': 'voting.confirmingShares',
  confirm: 'voting.waitingConfirmation'
} as const

function isVotingProgressStage(stage: string): stage is keyof typeof votingProgressLabels {
  return Object.prototype.hasOwnProperty.call(votingProgressLabels, stage)
}

export function isVotingProgressId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

export function parseVotingProgress(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  if (!('type' in value) || value.type !== 'ZCASH_VOTING_PROGRESS') return null
  if (!('progressId' in value) || !isVotingProgressId(value.progressId)) return null
  if (!('stage' in value) || typeof value.stage !== 'string') return null
  if (!isVotingProgressStage(value.stage)) return null
  if (!('proof' in value) || !('total' in value)) return null
  const { proof, total } = value
  if (!isNonNegativeInteger(proof) || !isNonNegativeInteger(total) || total < proof) return null
  return {
    type: value.type,
    progressId: value.progressId,
    stage: value.stage,
    proof,
    total
  }
}

export type VotingProgress = NonNullable<ReturnType<typeof parseVotingProgress>>

export interface VotingWork {
  message: string
  count?: number
  total?: number
}

const VOTING_PHASES: readonly VotingRoundPhase[] = [
  'uninitialized',
  'config_authenticated',
  'eligible',
  'round_prepared',
  'delegation_pending',
  'delegation_confirmed',
  'vote_pending',
  'vote_confirmed',
  'shares_confirmed',
  'not_eligible',
  'round_rejected',
  'expired'
]
const VOTING_ERROR_CODES: readonly VotingErrorCode[] = [
  'CONFIG_FETCH_FAILED',
  'CONFIG_UNTRUSTED',
  'ROUND_UNAUTHENTICATED',
  'ROUND_EXPIRED',
  'NETWORK_MISMATCH',
  'WALLET_NOT_SYNCED',
  'NOT_ELIGIBLE',
  'PIR_SNAPSHOT_MISMATCH',
  'PROOF_FAILED',
  'PERSISTENCE_FAILED',
  'SUBMISSION_REJECTED',
  'VOTING_POWER_ALREADY_USED',
  'SUBMISSION_UNKNOWN',
  'OPERATION_IN_PROGRESS',
  'RECOVERY_CONFLICT'
]

function isVotingErrorCode(value: string): value is VotingErrorCode {
  return VOTING_ERROR_CODES.some(code => code === value)
}

export function getVotingErrorCode(error: unknown): VotingErrorCode | undefined {
  if (error instanceof Error && isVotingErrorCode(error.name)) return error.name
  const message = error instanceof Error ? error.message : error
  if (typeof message !== 'string') return undefined
  const code = message.split(':', 1)[0]
  return isVotingErrorCode(code) ? code : undefined
}

export function isVotingPause(error: unknown): boolean {
  return (
    error instanceof TimeoutError ||
    getVotingErrorCode(error) === 'OPERATION_IN_PROGRESS' ||
    (error instanceof Error && /^(Offscreen|Worker) RPC timeout: voting\./.test(error.message))
  )
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value as Record<string, unknown>
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${label}`)
  return value
}

function requiredSafeInteger(value: unknown, label: string): number {
  if (!isNonNegativeInteger(value)) throw new Error(`Invalid ${label}`)
  return value
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseVotingDate(value: string): Date {
  const numeric = Number(value)
  const normalized =
    /^\d+$/.test(value) && Number.isSafeInteger(numeric)
      ? numeric < 1_000_000_000_000
        ? numeric * 1000
        : numeric
      : value
  return new Date(normalized)
}

function isForegroundComplete(status: VotingRoundStatus) {
  return (
    status.phase === 'shares_confirmed' ||
    (status.foregroundComplete === true && status.totalVotes > 0)
  )
}

export function getVotingDisplayStatus(
  round: VotingDiscovery['accepted'][number],
  status: VotingRoundStatus | null,
  powerAlreadyUsed = false
): 'active' | 'voting' | 'voted' | 'completed' | 'closed' | 'unverified' | 'powerAlreadyUsed' {
  if (status && isForegroundComplete(status)) return status.totalVotes > 0 ? 'voted' : 'completed'
  if (status?.phase === 'expired' || parseVotingDate(round.endsAt).getTime() <= Date.now()) {
    return 'closed'
  }
  if (!status) return 'unverified'
  if (status.phase === 'round_rejected') {
    return powerAlreadyUsed && status.nextAction === 'delegation_rejected'
      ? 'powerAlreadyUsed'
      : 'unverified'
  }
  return hasVotingWorkToResume(status) ? 'voting' : 'active'
}

export function formatVotingDate(value: string): string {
  const date = parseVotingDate(value)
  if (!Number.isFinite(date.getTime())) return '—'
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`
}

export function formatVotingZec(valueZats: string | undefined): string {
  if (!valueZats || !/^\d+$/.test(valueZats)) return '—'
  return formatBaseUnitAmount(BigInt(valueZats).toString(), ZEC_DECIMALS)
}

export function votingErrorKey(error: unknown): MessageKey {
  const raw = error instanceof Error ? error.message : String(error)
  const code = getVotingErrorCode(error)
  if (raw.split(':', 1)[0] === 'SYNC_BUSY') {
    return 'voting.syncBusy'
  }
  const messages: Record<VotingErrorCode, MessageKey> = {
    WALLET_NOT_SYNCED: 'voting.walletNotSynced',
    NOT_ELIGIBLE: 'voting.accountNotEligible',
    ROUND_EXPIRED: 'voting.roundExpired',
    NETWORK_MISMATCH: 'voting.networkMismatch',
    CONFIG_FETCH_FAILED: 'voting.configFetchFailed',
    CONFIG_UNTRUSTED: 'voting.configUntrusted',
    ROUND_UNAUTHENTICATED: 'voting.roundUnauthenticated',
    OPERATION_IN_PROGRESS: 'voting.inProgress',
    SUBMISSION_UNKNOWN: 'voting.submissionUnknown',
    SUBMISSION_REJECTED: 'voting.submissionRejected',
    VOTING_POWER_ALREADY_USED: 'voting.powerAlreadyUsed',
    PIR_SNAPSHOT_MISMATCH: 'voting.snapshotMismatch',
    PROOF_FAILED: 'voting.proofFailed',
    PERSISTENCE_FAILED: 'voting.persistenceFailed',
    RECOVERY_CONFLICT: 'voting.recoveryConflict'
  }
  return code ? messages[code] : 'voting.failed'
}

export type VotingChoices = Readonly<Record<number, number | 'skip' | undefined>>

function hasSavedVotingBallot(status: VotingRoundStatus): boolean {
  return status.totalVotes > 0
}

type VotingSubmissionAction =
  | { action: 'prepareRound' | 'submitDelegation' | 'resumeRound' }
  | { action: 'submitBallot'; decisions: readonly BallotDecision[] }

type VotingSubmissionRequest = (VotingSubmissionAction | { action: 'roundStatus' }) & {
  roundId: string
}

export const VOTING_CONFIRMATION_INTERVAL_MS = 15_000
export const VOTING_IDLE_TIMEOUT_MS = 120_000
const votingRequests = new InFlightRequests<unknown>()

function isVotingTerminal(phase: VotingRoundPhase): boolean {
  return (
    phase === 'shares_confirmed' ||
    phase === 'expired' ||
    phase === 'not_eligible' ||
    phase === 'round_rejected'
  )
}

function isVotePending(phase: VotingRoundPhase): boolean {
  return phase === 'vote_pending' || phase === 'vote_confirmed'
}

function hasVotingBallot(status: VotingRoundStatus): boolean {
  return hasSavedVotingBallot(status) || isVotePending(status.phase)
}

function hasVotingWorkToResume(status: VotingRoundStatus): boolean {
  return status.phase === 'delegation_pending' || hasVotingBallot(status)
}

function needsVotingTracking(status: VotingRoundStatus) {
  return isForegroundComplete(status) && status.trackingPending && !isVotingTerminal(status.phase)
}

type VotingFooterAction = { kind: 'submit'; disabled: boolean } | { kind: 'resume' } | null

export function getVotingRoundControls({
  round,
  status,
  eligibility,
  proposals,
  choices,
  submissionFailed,
  submissionRejected = false,
  paused = false
}: {
  round: VotingDiscovery['accepted'][number] | null
  status: VotingRoundStatus | null
  eligibility: VotingEligibility | null
  proposals: readonly VotingProposal[]
  choices: VotingChoices
  submissionFailed: boolean
  submissionRejected?: boolean
  paused?: boolean
}) {
  const phase = status?.phase
  const savedBallot = status !== null && hasSavedVotingBallot(status)
  const complete = status !== null && isForegroundComplete(status)
  const submitted = complete || (status !== null && hasVotingBallot(status))
  const closed =
    phase === 'expired' || (round !== null && parseVotingDate(round.endsAt).getTime() <= Date.now())
  const registrationRejected =
    (phase === 'round_rejected' && status?.nextAction === 'delegation_rejected') ||
    (submissionRejected && (phase === 'delegation_pending' || phase === 'round_prepared'))
  const active =
    round !== null &&
    status !== null &&
    !closed &&
    !complete &&
    !registrationRejected &&
    !isVotingTerminal(status.phase)
  const resumable = active && hasVotingWorkToResume(status)
  const autoResume = active && savedBallot && !submissionFailed && !paused
  const canChoose = active && !submitted && eligibility?.eligible === true && proposals.length > 0
  const answered = proposals.filter(proposal => choices[proposal.proposalId] !== undefined).length
  const hasSelection = proposals.some(proposal => typeof choices[proposal.proposalId] === 'number')
  const allAnswered = answered === proposals.length
  const canSubmit = canChoose && allAnswered && hasSelection
  let footerAction: VotingFooterAction = null
  if (!autoResume) {
    if ((paused && active) || (resumable && !canSubmit)) footerAction = { kind: 'resume' }
    else if (canChoose) footerAction = { kind: 'submit', disabled: !canSubmit }
  }

  return {
    complete,
    tracking: !closed && status !== null && needsVotingTracking(status),
    submitted,
    closed,
    registrationRejected,
    canChoose,
    canSubmit,
    answered,
    allSkipped: canChoose && allAnswered && !hasSelection,
    autoResume,
    footerAction
  }
}

function nextVotingAction(
  status: VotingRoundStatus,
  decisions: readonly BallotDecision[] | null
): VotingSubmissionAction | null {
  const { phase, nextAction } = status
  if (isVotingTerminal(phase) || isForegroundComplete(status)) return null
  if (phase === 'delegation_pending') {
    return { action: nextAction === 'submit_delegation' ? 'submitDelegation' : 'resumeRound' }
  }
  if (hasVotingBallot(status)) return { action: 'resumeRound' }
  if (!decisions) return null

  switch (phase) {
    case 'uninitialized':
    case 'config_authenticated':
    case 'eligible':
      return { action: 'prepareRound' }
    case 'round_prepared':
      return { action: 'submitDelegation' }
    case 'delegation_confirmed':
      if (nextAction !== 'submit_ballot') throw new Error('SUBMISSION_UNKNOWN')
      return { action: 'submitBallot', decisions }
    default:
      return null
  }
}

function votingActionProgress(
  action: VotingSubmissionAction['action'],
  status: VotingRoundStatus
): MessageKey {
  if (action === 'prepareRound') return 'voting.preparingPower'
  if (action === 'submitDelegation') return 'voting.registering'
  if (status.nextAction === 'submit_shares') return 'voting.deliveringShares'
  if (status.phase === 'vote_confirmed') return 'voting.confirmingShares'
  if (['poll_delegation', 'poll_vote', 'poll_vote_batch'].includes(status.nextAction)) {
    return 'voting.waitingConfirmation'
  }
  return 'voting.submitting'
}

export async function advanceVotingBallot({
  roundId,
  walletId,
  accountId,
  decisions,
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
  const report = (progress: VotingProgress) => {
    if (signal.aborted) return
    markProgress(progress.stage === 'vote-proof' ? `proof:${progress.proof}` : progress.stage)
    const message = t(votingProgressLabels[progress.stage])
    if (progress.stage === 'vote-proof' && progress.proof > 0) {
      onProgress({ message, count: progress.proof, total: progress.total })
    } else {
      onProgress({ message })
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
    let reviewedBallot = decisions
    while (true) {
      signal.throwIfAborted()
      if (hasVotingBallot(status)) reviewedBallot = null
      const step = nextVotingAction(status, reviewedBallot)
      if (!step) return status

      const message = t(votingActionProgress(step.action, status))
      if (step.action === 'submitDelegation' && status.totalBundles > 0) {
        onProgress({ message, count: status.completedBundles, total: status.totalBundles })
      } else if (status.phase === 'vote_pending' && status.totalVotes > 0) {
        onProgress({ message, count: status.confirmedVotes, total: status.totalVotes })
      } else {
        onProgress({ message })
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
      if (
        step.action === 'submitBallot' &&
        !hasSavedVotingBallot(next) &&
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

/** Only explicit, reviewed decisions may become a ballot; an empty ballot casts no vote. */
export function createVotingBallot(
  proposals: readonly VotingProposal[],
  choices: VotingChoices
): BallotDecision[] {
  const decisions = proposals.map<BallotDecision>(proposal => {
    const choice = choices[proposal.proposalId]
    if (choice === undefined) throw new Error('Choose an option or skip each proposal.')
    return choice === 'skip'
      ? { kind: 'skip', proposalId: proposal.proposalId }
      : { kind: 'choice', proposalId: proposal.proposalId, option: choice }
  })
  validateVotingDecisions(proposals, decisions)
  if (!decisions.some(decision => decision.kind === 'choice')) {
    throw new Error('Choose an option for at least one proposal.')
  }
  return decisions
}

export function parseVotingDiscovery(value: unknown): VotingDiscovery {
  const input = record(value, 'voting discovery')
  if (!Array.isArray(input.accepted) || !Array.isArray(input.rejected)) {
    throw new Error('Invalid voting discovery')
  }
  const accepted = input.accepted.map(item => {
    const round = record(item, 'voting round')
    return {
      roundId: requiredString(round.roundId, 'round ID'),
      name: requiredString(round.name, 'round name'),
      snapshotHeight: requiredSafeInteger(round.snapshotHeight, 'snapshot height'),
      startsAt: requiredString(round.startsAt, 'round start date'),
      endsAt: requiredString(round.endsAt, 'round end date'),
      proposalCount: requiredSafeInteger(round.proposalCount, 'proposal count')
    }
  })
  const rejected = input.rejected.map(item => {
    const round = record(item, 'rejected voting round')
    const code = requiredString(round.code, 'voting rejection code')
    if (!isVotingErrorCode(code)) {
      throw new Error('Invalid voting rejection code')
    }
    return {
      roundId: requiredString(round.roundId, 'round ID'),
      code,
      message: requiredString(round.message, 'voting rejection message')
    }
  })
  return {
    accepted,
    rejected,
    configFingerprint: requiredString(input.configFingerprint, 'voting config fingerprint')
  }
}

function parsePhase(value: unknown): VotingRoundPhase {
  if (typeof value !== 'string' || !VOTING_PHASES.includes(value as VotingRoundPhase)) {
    throw new Error('Invalid voting phase')
  }
  return value as VotingRoundPhase
}

export function parseVotingEligibility(value: unknown): VotingEligibility {
  const input = record(value, 'voting eligibility')
  const reason = input.eligible === true ? (input.reasonCode ?? null) : input.reasonCode
  if (
    reason !== null &&
    reason !== 'INSUFFICIENT_SNAPSHOT_VALUE' &&
    reason !== 'INSUFFICIENT_VOTING_POWER'
  ) {
    throw new Error('Invalid voting eligibility reason')
  }
  if (typeof input.eligible !== 'boolean') throw new Error('Invalid voting eligibility')
  return {
    roundId: requiredString(input.roundId, 'round ID'),
    eligible: input.eligible,
    snapshotVotingValueZats: requiredString(input.snapshotVotingValueZats, 'snapshot value'),
    minimumRequiredZats: requiredString(input.minimumRequiredZats, 'minimum voting value'),
    reasonCode: reason,
    selectedValueZats: requiredString(input.selectedValueZats, 'selected value'),
    votingPower: requiredString(input.votingPower, 'voting power'),
    selectedNoteCount: requiredSafeInteger(input.selectedNoteCount, 'selected note count'),
    bundleCount: requiredSafeInteger(input.bundleCount, 'bundle count'),
    trimmedValueZats: requiredString(input.trimmedValueZats, 'trimmed voting value')
  }
}

export function parseVotingRoundStatus(
  value: unknown,
  expectedRoundId?: string
): VotingRoundStatus {
  const input = record(value, 'voting status')
  const roundId = requiredString(input.roundId, 'round ID')
  if (expectedRoundId !== undefined && roundId !== expectedRoundId)
    throw new Error('RECOVERY_CONFLICT')
  const phase = parsePhase(input.phase)
  const { foregroundComplete, trackingPending } = input
  const confirmedVotes = requiredSafeInteger(input.confirmedVotes, 'confirmed vote count')
  const totalVotes = requiredSafeInteger(input.totalVotes, 'total vote count')
  if (
    typeof foregroundComplete !== 'boolean' ||
    typeof trackingPending !== 'boolean' ||
    ((foregroundComplete || phase === 'shares_confirmed') && confirmedVotes !== totalVotes) ||
    (phase === 'shares_confirmed' && trackingPending)
  ) {
    throw new Error('Invalid voting completion status')
  }
  return {
    roundId,
    phase,
    foregroundComplete,
    trackingPending,
    completedBundles: requiredSafeInteger(input.completedBundles, 'completed bundle count'),
    totalBundles: requiredSafeInteger(input.totalBundles, 'total bundle count'),
    nextAction: requiredString(input.nextAction, 'next voting action'),
    confirmedVotes,
    totalVotes,
    confirmedHelpers: requiredSafeInteger(input.confirmedHelpers, 'confirmed helper count'),
    requiredHelpers: requiredSafeInteger(input.requiredHelpers, 'required helper count')
  }
}

export function parseVotingProposals(value: unknown): VotingProposal[] {
  if (!Array.isArray(value)) throw new Error('Invalid voting proposals')
  return value.map(item => {
    const input = record(item, 'voting proposal')
    if (!Array.isArray(input.options)) throw new Error('Invalid voting proposal options')
    return {
      proposalId: requiredSafeInteger(input.proposalId, 'proposal ID'),
      title: requiredString(input.title, 'proposal title'),
      options: input.options.map(option => requiredString(option, 'proposal option'))
    }
  })
}

export function parseBallotDecisions(value: unknown): BallotDecision[] | null {
  if (!Array.isArray(value)) return null
  const decisions: BallotDecision[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null
    if (!('proposalId' in item) || !isNonNegativeInteger(item.proposalId) || !('kind' in item))
      return null
    if (item.kind === 'skip' && Object.keys(item).length === 2) {
      decisions.push({ kind: 'skip', proposalId: item.proposalId })
    } else if (
      item.kind === 'choice' &&
      Object.keys(item).length === 3 &&
      'option' in item &&
      isNonNegativeInteger(item.option)
    ) {
      decisions.push({ kind: 'choice', proposalId: item.proposalId, option: item.option })
    } else {
      return null
    }
  }
  return decisions
}

export function validateVotingDecisions(
  proposals: readonly VotingProposal[],
  decisions: readonly BallotDecision[]
): void {
  if (decisions.length !== proposals.length) {
    throw new Error('Each proposal requires one voting decision')
  }
  const byProposal = new Map(proposals.map(proposal => [proposal.proposalId, proposal]))
  for (const decision of decisions) {
    const proposal = byProposal.get(decision.proposalId)
    if (!proposal) throw new Error('Voting decision references an unknown proposal')
    if (
      decision.kind === 'choice' &&
      (!isNonNegativeInteger(decision.option) || decision.option >= proposal.options.length)
    ) {
      throw new Error('Voting decision is invalid')
    }
    byProposal.delete(decision.proposalId)
  }
}
