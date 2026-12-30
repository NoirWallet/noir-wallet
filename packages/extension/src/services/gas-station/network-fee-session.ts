import type { GasStationReview } from '@/services/gas-station/review'

export type NetworkFeePayer = 'token' | 'station'

export interface NetworkFeeSessionSnapshot {
  readonly payer: NetworkFeePayer
  readonly userPayer: NetworkFeePayer | null
  readonly review: GasStationReview | null
  readonly fundingPhase: 'funding' | 'submitting' | null
  readonly fundingStatus: string | null
  readonly fundingTaskId: string | null
  /** Amount sent to the gas request, in native base units. */
  readonly fundingAmount: string | null
}

interface FundingObserver {
  readonly owner: unknown
  readonly notify: (snapshot: NetworkFeeSessionSnapshot) => void
}

type Session = {
  payer: NetworkFeePayer
  userPayer: NetworkFeePayer | null
  review: GasStationReview | null
  fundingPhase: 'funding' | 'submitting' | null
  fundingStatus: string | null
  fundingTaskId: string | null
  fundingAmount: string | null
  initializedScope: string | null
  incomingPayer: NetworkFeePayer | null
  listeners: Set<() => void>
  fundingObserver: FundingObserver | null
  snapshot: NetworkFeeSessionSnapshot
}

const sessions = new Map<string, Session>()
const rememberedPayers = new Map<string, NetworkFeePayer>()

function snapshotOf(
  session: Omit<Session, 'snapshot' | 'listeners' | 'fundingObserver'>
): NetworkFeeSessionSnapshot {
  return {
    payer: session.payer,
    userPayer: session.userPayer,
    review: session.review,
    fundingPhase: session.fundingPhase,
    fundingStatus: session.fundingStatus,
    fundingTaskId: session.fundingTaskId,
    fundingAmount: session.fundingAmount
  }
}

function emptySession(): Session {
  const session = {
    payer: 'token' as const,
    userPayer: null,
    review: null,
    fundingPhase: null,
    fundingStatus: null,
    fundingTaskId: null,
    fundingAmount: null,
    initializedScope: null,
    incomingPayer: null,
    listeners: new Set<() => void>(),
    fundingObserver: null,
    snapshot: {
      payer: 'token' as const,
      userPayer: null,
      review: null,
      fundingPhase: null,
      fundingStatus: null,
      fundingTaskId: null,
      fundingAmount: null
    }
  }
  return session
}

function sessionOf(key: string): Session {
  const existing = sessions.get(key)
  if (existing) return existing
  const created = emptySession()
  sessions.set(key, created)
  return created
}

function emit(session: Session): void {
  session.snapshot = snapshotOf(session)
  for (const listener of session.listeners) listener()
}

export function networkFeeSessionKey(input: {
  readonly network: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly chainId: string
  readonly intentKey: string
}): string {
  return `${input.network}:${input.walletId ?? ''}:${input.accountId ?? ''}:${input.chainId}:${input.intentKey}`
}

/** Funding covers the L1 data fee, so a review is stale when either fee changes. */
export function networkFeeReviewKey(
  intentKey: string,
  fee: { readonly raw: string; readonly l1FeeWei?: string | null }
): string {
  return `${intentKey}:${fee.raw}:${fee.l1FeeWei || '0'}`
}

export function readNetworkFeeSession(key: string): NetworkFeeSessionSnapshot {
  return sessionOf(key).snapshot
}

export function subscribeNetworkFeeSession(key: string, listener: () => void): () => void {
  const session = sessionOf(key)
  session.listeners.add(listener)
  return () => {
    session.listeners.delete(listener)
  }
}

/**
 * Reports funding progress to the page. The submission view removes the fee row, so this must
 * outlive the fee component. Each page follows one session; binding a new one drops the previous.
 */
export function bindNetworkFeeFunding(key: string, observer: FundingObserver | null): void {
  if (observer?.owner) releaseNetworkFeeFundingOwner(observer.owner)
  sessionOf(key).fundingObserver = observer
}

export function releaseNetworkFeeFundingOwner(owner: unknown): void {
  for (const session of sessions.values()) {
    if (session.fundingObserver?.owner === owner) session.fundingObserver = null
  }
}

export function rememberNetworkFeePayer(scope: string, payer: NetworkFeePayer): void {
  rememberedPayers.set(scope, payer)
}

export function readRememberedNetworkFeePayer(scope: string): NetworkFeePayer | null {
  return rememberedPayers.get(scope) ?? null
}

export function setNetworkFeePayer(
  key: string,
  payer: NetworkFeePayer,
  options?: { readonly user?: boolean; readonly scope?: string }
): void {
  const session = sessionOf(key)
  if (options?.user) {
    session.userPayer = payer
    if (options.scope) rememberNetworkFeePayer(options.scope, payer)
  }
  if (session.payer === payer && !options?.user) return
  session.payer = payer
  emit(session)
}

export function initializeNetworkFeePayer(
  key: string,
  input: {
    readonly scope: string
    readonly requestedPayer?: NetworkFeePayer | null
    readonly defaultPayer: NetworkFeePayer
  }
): void {
  const session = sessionOf(key)
  if (session.initializedScope === input.scope) {
    const incoming = input.requestedPayer ?? null
    if (incoming && !session.incomingPayer && !session.userPayer) {
      session.incomingPayer = incoming
      session.payer = incoming
      emit(session)
    }
    return
  }
  if (session.initializedScope !== null) session.userPayer = null
  session.initializedScope = input.scope
  if (session.userPayer) return
  const remembered = readRememberedNetworkFeePayer(input.scope)
  session.incomingPayer = input.requestedPayer ?? remembered
  // A refreshed quote starts a new session, so carry the user's explicit choice over.
  if (!input.requestedPayer) session.userPayer = remembered
  session.payer = session.incomingPayer ?? input.defaultPayer
  emit(session)
}

export function setNetworkFeeReview(key: string, review: GasStationReview | null): void {
  const session = sessionOf(key)
  session.review = review
  emit(session)
}

export function setNetworkFeeFunding(
  key: string,
  input: {
    readonly phase: 'funding' | 'submitting' | null
    readonly status: string | null
    readonly taskId?: string | null
    readonly amount?: string | null
  }
): void {
  const session = sessionOf(key)
  session.fundingPhase = input.phase
  session.fundingStatus = input.status
  if (input.taskId !== undefined) session.fundingTaskId = input.taskId
  if (input.amount !== undefined) session.fundingAmount = input.amount
  emit(session)
  session.fundingObserver?.notify(session.snapshot)
}

export function dismissNetworkFeeSession(key: string): void {
  const session = sessions.get(key)
  if (!session) return
  if (session.fundingTaskId) return
  session.review = null
  session.fundingPhase = null
  session.fundingStatus = null
  session.fundingAmount = null
  emit(session)
}

export function networkFeeSessionFrozen(key: string): boolean {
  return sessionOf(key).fundingPhase !== null
}
