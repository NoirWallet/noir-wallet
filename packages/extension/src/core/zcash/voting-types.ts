export type VotingErrorCode =
  | 'CONFIG_FETCH_FAILED'
  | 'CONFIG_UNTRUSTED'
  | 'ROUND_UNAUTHENTICATED'
  | 'ROUND_EXPIRED'
  | 'NETWORK_MISMATCH'
  | 'WALLET_NOT_SYNCED'
  | 'NOT_ELIGIBLE'
  | 'SNAPSHOT_FETCH_FAILED'
  | 'SNAPSHOT_VALIDATION_FAILED'
  | 'PIR_UNAVAILABLE'
  | 'PIR_SNAPSHOT_MISMATCH'
  | 'PIR_QUERY_FAILED'
  | 'PROOF_FAILED'
  | 'PERSISTENCE_FAILED'
  | 'SUBMISSION_REJECTED'
  | 'VOTING_POWER_ALREADY_USED'
  | 'SUBMISSION_UNKNOWN'
  | 'OPERATION_IN_PROGRESS'
  | 'RECOVERY_CONFLICT'

export type VotingRoundPhase =
  | 'uninitialized'
  | 'config_authenticated'
  | 'eligible'
  | 'round_prepared'
  | 'delegation_pending'
  | 'delegation_confirmed'
  | 'vote_pending'
  | 'vote_confirmed'
  | 'shares_confirmed'
  | 'not_eligible'
  | 'round_rejected'
  | 'expired'

interface VotingRoundMetadata {
  roundId: string
  name: string
  endsAt: string
  proposalCount: number
}

export interface VotingDiscovery {
  accepted: Array<VotingRoundMetadata & { snapshotHeight: number; startsAt: string }>
  rejected: Array<{ roundId: string; code: VotingErrorCode; message: string }>
  history: Array<VotingRoundMetadata & { description: string; status: 'tallying' | 'closed' }>
  display: Array<{
    roundId: string
    description: string
    proposalDescriptions: Array<{ proposalId: number; description: string }>
  }>
  configFingerprint: string
}

export interface VotingProposal {
  proposalId: number
  title: string
  options: string[]
}

export type BallotDecision =
  | { kind: 'choice'; proposalId: number; option: number }
  | { kind: 'skip'; proposalId: number }

interface VotingSelection {
  roundId: string
  bundleCount: number
  selectedNoteCount: number
  votingPower: string
}

export interface VotingEligibility extends VotingSelection {
  eligible: boolean
  snapshotVotingValueZats: string
  minimumRequiredZats: string
  reasonCode: 'INSUFFICIENT_SNAPSHOT_VALUE' | 'INSUFFICIENT_VOTING_POWER' | null
  selectedValueZats: string
  trimmedValueZats: string
}

export interface PreparedVotingRound extends VotingSelection {
  state: VotingRoundPhase
}

export interface VotingActionResult {
  roundId: string
  phase: VotingRoundPhase
  completedBundles: number
  totalBundles: number
  nextAction: string
}

export interface VotingRoundStatus extends VotingActionResult {
  confirmedVotes: number
  totalVotes: number
  confirmedHelpers: number
  requiredHelpers: number
  foregroundComplete: boolean
  trackingPending: boolean
}
