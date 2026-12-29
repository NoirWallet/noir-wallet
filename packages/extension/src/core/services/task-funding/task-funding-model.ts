import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { parseTaskPeaScope, type TaskPeaScope } from '@/core/accounts/task-pea'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  MAX_UINT64,
  readArray,
  readBoolean,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { solanaSweepLamports, TASK_FUNDING_MAX_LEGS } from './task-funding-amounts'

// chrome.storage.local key prefix for funding loops; one key per loop.
export const TASK_FUNDING_LOOP_STORAGE_PREFIX = 'task_funding_loop_v1:'
// A failed delivery is quoted and sent once more before its funds are left in Shield.
export const TASK_FUNDING_MAX_DELIVERY_ATTEMPTS = 2
// A sweep refunded by the deposit service is sent again at most twice.
export const TASK_FUNDING_MAX_SWEEP_ATTEMPTS = 3
// The longest window a spread release plans its deliveries in. Each delivery quotes afresh when it
// leaves Shield, so one held past the window for the other legs' funding to land is still sent.
export const TASK_FUNDING_MAX_SPREAD_WINDOW_MS = 50 * 60_000

// The workbench's chain evidence flags two task addresses whose funding arrives, or whose funds go
// out, less than a minute apart. Each leg keeps those steps, and Solana work swaps, at least the
// minimum after the same step of the others, which leaves room for a transaction that lands late,
// and draws its random gaps from this range. Trades and the sales of a return need no gap.
export const TASK_STEP_GAP_MIN_MS = 90_000
export const TASK_STEP_GAP_MAX_MS = 180_000

// About how long each further task address adds to spread funding: the deposit service paying the
// previous one out and the wallet seeing it land, then the average gap after that.
export const TASK_FUNDING_SPREAD_STEP_ESTIMATE_MS = 3 * 60_000

/**
 * About how long spread funding of `legCount` legs takes with `windowMs` chosen. Each leg waits for
 * the previous one's funding to land, so a window shorter than those waits adds nothing.
 */
export function estimateSpreadFundingMs(legCount: number, windowMs: number): number {
  return Math.max(windowMs, Math.max(0, legCount - 1) * TASK_FUNDING_SPREAD_STEP_ESTIMATE_MS)
}

/**
 * `count` random release offsets inside `windowMs`, in random order. Any two are at least
 * `TASK_STEP_GAP_MIN_MS` apart, or as far apart as the window allows when it is too short for that.
 */
export function spreadReleaseOffsets(
  count: number,
  windowMs: number,
  random: () => number
): number[] {
  if (count <= 0) return []
  if (windowMs <= 0 || count === 1) {
    return Array.from({ length: count }, () => Math.floor(random() * Math.max(windowMs, 0)))
  }
  const gap = Math.min(TASK_STEP_GAP_MIN_MS, Math.floor(windowMs / (count - 1)))
  const slack = windowMs - gap * (count - 1)
  // Random points in the leftover room, sorted, then pushed apart by the gap.
  const offsets = Array.from({ length: count }, () => Math.floor(random() * (slack + 1)))
    .sort((a, b) => a - b)
    .map((point, index) => Math.min(point + index * gap, windowMs))
  for (let index = offsets.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[offsets[index], offsets[other]] = [offsets[other]!, offsets[index]!]
  }
  return offsets
}

// The share of its principal a leg swaps for a task's stand-in work, in basis points.
export const TASK_WORK_SHARE_MIN_BPS = 100
export const TASK_WORK_SHARE_MAX_BPS = 9_000

export const TASK_FUNDING_MAX_CLOSE_ACCOUNTS = 8

export const TASK_FUNDING_LOOP_STAGES = Object.freeze([
  'review',
  'funding',
  'unwinding',
  'closed'
] as const)
export type TaskFundingLoopStage = (typeof TASK_FUNDING_LOOP_STAGES)[number]

export const TASK_DELIVERY_KINDS = Object.freeze(['principal', 'gas'] as const)
export type TaskDeliveryKind = (typeof TASK_DELIVERY_KINDS)[number]

export const TASK_DELIVERY_STATES = Object.freeze([
  'planned',
  'submitted',
  'arrived',
  'refunded',
  // Never left Shield: the task ended or its address returned before the delivery went out.
  'cancelled'
] as const)
export type TaskDeliveryState = (typeof TASK_DELIVERY_STATES)[number]

export const TASK_TRANSACTION_KINDS = Object.freeze([
  'work-swap',
  // A swap the workbench asks for on a funded leg; unlike the one work swap, it may repeat.
  'trade',
  'swap-back',
  'close',
  'sweep',
  // EVM only: lets a trading contract take what the leg sells, or the bnbZEC a ZEC task buys with.
  'approve',
  // EVM only: a ZEC task's leg swaps its BNB, all but what it keeps for gas, into bnbZEC once its
  // funding has arrived.
  'zec-swap'
] as const)
export type TaskTransactionKind = (typeof TASK_TRANSACTION_KINDS)[number]

// Swaps a leg sends while its task is funding; the rest belong to its return.
function isFundingSwap(kind: TaskTransactionKind | undefined): boolean {
  return kind === 'work-swap' || kind === 'trade' || kind === 'zec-swap'
}

export const TASK_UNWIND_STATES = Object.freeze([
  'idle',
  'active',
  'depositing',
  'swept',
  'retired',
  'blocked'
] as const)
export type TaskUnwindState = (typeof TASK_UNWIND_STATES)[number]

export const TASK_UNWIND_BLOCK_REASONS = Object.freeze([
  'token-account-locked',
  'unswappable-token',
  'dust',
  'refunded-repeatedly'
] as const)
export type TaskUnwindBlockReason = (typeof TASK_UNWIND_BLOCK_REASONS)[number]

// Solana loops are the original kind; EVM loops (BSC) carry `evmChainId` instead.
export type TaskFundingFamily = 'solana' | 'evm'

export interface TaskFundingAsset {
  readonly assetId: string
  readonly protocolAssetId: string
  // The deposit service's chain name, which Shield withdraw requests carry.
  readonly chainName: string
  readonly symbol: string
  readonly decimals: number
  // SPL mint or ERC-20 contract; null for the chain's native coin.
  readonly mint: string | null
}

export interface TaskFundingRelease {
  readonly mode: 'immediate' | 'spread'
  readonly windowMs: number
}

export interface TaskDeliveryAttempt {
  // The Shield withdraw plan that carries this attempt.
  readonly fundingPlanId: string
  readonly preparedAt: number
  readonly submittedAt?: number
  readonly outcome?: 'arrived' | 'failed'
  readonly settledAt?: number
  readonly failureStatus?: string
  readonly transactionHash?: string
  readonly receivedRaw?: string
  // Block time of the transaction that delivered the funds.
  readonly arrivedAt?: number
}

// A delivery paid from the user's own Zcash account: a 1Click swap of ZEC into the leg's native
// coin, sent straight to the leg. Its attempt's plan id is this prefix and the 1Click quote id.
export const TASK_ZCASH_PLAN_PREFIX = 'zcash:'

export function isZcashAttempt(attempt: Pick<TaskDeliveryAttempt, 'fundingPlanId'>): boolean {
  return attempt.fundingPlanId.startsWith(TASK_ZCASH_PLAN_PREFIX)
}

export interface TaskDelivery {
  readonly kind: TaskDeliveryKind
  readonly amountRaw: string
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly releaseAt: number
  readonly state: TaskDeliveryState
  readonly attempts: readonly TaskDeliveryAttempt[]
}

export interface TaskPendingTransaction {
  readonly kind: TaskTransactionKind
  // Solana signature, or EVM transaction hash.
  readonly signature: string
  // Base64 on Solana, 0x hex on EVM.
  readonly signedTransaction: string
  // Solana only: the transaction cannot land after this block height.
  readonly lastValidBlockHeight?: number
  // EVM only: the sender nonce this transaction uses.
  readonly nonce?: number
  readonly sentAt: number
  // Native fee in the chain's smallest unit (lamports or wei); on EVM, the most it can cost.
  readonly feeLamports: string
  readonly amountRaw?: string
  readonly mint?: string
  // EVM only: the token a buy brings into the leg.
  readonly outputMint?: string
  readonly depositId?: string
}

export interface TaskTransactionRecord {
  readonly kind: TaskTransactionKind
  readonly signature: string
  readonly outcome: 'confirmed' | 'failed' | 'expired'
  readonly feeLamports: string
  // Signed change of the leg's lamports in this transaction, fee included, read from chain.
  readonly nativeDeltaRaw?: string
  readonly at: number
}

export interface TaskSweepDeposit {
  readonly depositId: string
  readonly amountRaw: string
  readonly outcome?: 'settled' | 'refunded' | 'failed'
  readonly settledOutputRaw?: string
}

export interface TaskLegUnwind {
  readonly state: TaskUnwindState
  readonly deposits: readonly TaskSweepDeposit[]
  readonly blockedReason?: TaskUnwindBlockReason
  // A withdrawal: the leg sends its trading coin back to Shield but keeps its other tokens and the
  // gas to sell them, and trades on once the deposit settles. Only while the loop is funding.
  readonly keep?: true
}

// More funding for a BSC leg that already trades, paid from the user's Zcash account through a
// 1Click swap of ZEC into BNB sent straight to the leg.
export interface TaskTopUp {
  readonly quoteId: string
  // ZEC, in zatoshi.
  readonly amountRaw: string
  // The leg's native coin, in its smallest unit.
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly sentAt: number
  readonly outcome?: 'arrived' | 'failed'
  readonly settledAt?: number
  readonly failureStatus?: string
  readonly transactionHash?: string
  readonly receivedRaw?: string
  readonly arrivedAt?: number
}

export const MAX_TASK_LEG_TOP_UPS = 64

// What a finished withdrawal moved to Shield, kept once the leg trades on.
export interface TaskWithdrawal {
  // The sweep that paid the deposit.
  readonly signature: string
  // What the sweep sent, in the leg's native coin.
  readonly amountRaw: string
  // What Shield credited for it, in the coin the task returns as.
  readonly settledOutputRaw: string
  // When the wallet saw the deposit settled.
  readonly settledAt: number
}

// A work swap the user asked for that has not gone out yet.
export interface TaskLegWork {
  // The swap waits for the leg's funding and goes out no earlier than this.
  readonly after: number
  // Share of the principal the leg received.
  readonly shareBps: number
}

export interface TaskFundingLeg {
  readonly legIndex: number
  readonly address: string
  readonly deliveries: readonly TaskDelivery[]
  // At most one Solana transaction per leg is in flight, so a sweep never races a swap.
  readonly pending?: TaskPendingTransaction
  readonly transactions: readonly TaskTransactionRecord[]
  readonly worked: boolean
  // Legs send their work swaps one at a time, so the chain does not show them swapping together.
  readonly work?: TaskLegWork
  readonly unwind: TaskLegUnwind
  // The leg sends nothing for its return before this time. Legs start their return, and repeat a
  // step of it, at different times, so the chain does not show them moving together.
  readonly unwindAfter?: number
  // EVM only: tokens this leg has bought. The chain cannot list an address's tokens, so these are
  // the ones its return sells back before the native sweep.
  readonly heldTokens?: readonly string[]
  // EVM only: funding added from Zcash after the leg's first funding, oldest first.
  readonly topUps?: readonly TaskTopUp[]
  // EVM only: the latest withdrawal that finished with something credited to Shield.
  readonly lastWithdrawal?: TaskWithdrawal
}

export const MAX_TASK_LEG_HELD_TOKENS = 16

// A funding loop whose next scheduled step ran late stops until the user continues or ends it.
export interface TaskFundingPause {
  readonly since: number
  // When the step that ran late was due.
  readonly missedAt: number
}

export interface TaskFundingLoop {
  readonly schemaVersion: 1
  readonly loopId: string
  readonly scope: TaskPeaScope
  readonly taskSequence: number
  // Exactly one of these is set: Solana loops keep their original field.
  readonly solanaChainId?: string
  readonly evmChainId?: string
  // EVM only: the task trades in bnbZEC. Funding still arrives, and returns, in BNB.
  readonly evmPay?: 'zec'
  // EVM only: the coin Shield pays out and takes back, when it is not the principal. Shield ZEC
  // reaches the legs as BNB, and their return lands back in Shield as ZEC. A principal delivery's
  // amount is then in this coin, and its expected and minimum outputs in the principal.
  readonly shieldAsset?: TaskFundingAsset
  // EVM only: the user's Zcash account pays the funding instead of Shield, through this 1Click
  // quote. Its one leg's delivery is the ZEC sent, as with Shield ZEC, and its return still lands in
  // Shield as ZEC.
  readonly zcashQuoteId?: string
  readonly principal: TaskFundingAsset
  readonly gas: TaskFundingAsset | null
  readonly release: TaskFundingRelease
  readonly slippageBps: number
  readonly stage: TaskFundingLoopStage
  readonly reviewFingerprint: string
  readonly reviewExpiresAt: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly approvedAt?: number
  // Funding only, and never with endRequestedAt.
  readonly pause?: TaskFundingPause
  // When the user chose to end the task and return it to Shield; kept once set.
  readonly endRequestedAt?: number
  // A loop for a task the wallet found on chain from its recovery phrase. Its legs have no
  // deliveries: whatever they hold came before this device knew of them.
  readonly recoveredAt?: number
  readonly unwindStartedAt?: number
  readonly closedAt?: number
  // Validation drill: this leg's first principal delivery is prepared but held unsigned until it
  // is abandoned, so the retry path runs against the real services without funds leaving Shield.
  readonly drill?: Readonly<{ legIndex: number }>
  readonly legs: readonly TaskFundingLeg[]
}

export function taskFundingFamily(loop: Pick<TaskFundingLoop, 'evmChainId'>): TaskFundingFamily {
  return loop.evmChainId !== undefined ? 'evm' : 'solana'
}

/** The CAIP-2 chain the loop's legs live on. */
export function taskFundingChainId(
  loop: Pick<TaskFundingLoop, 'solanaChainId' | 'evmChainId'>
): string {
  const chainId = loop.evmChainId ?? loop.solanaChainId
  if (chainId === undefined) throw new Error('Task funding loop has no chain')
  return chainId
}

function freezeDelivery(delivery: TaskDelivery): TaskDelivery {
  return parseTaskDelivery(delivery, 'task delivery')
}

export interface TaskFundingDeliveryReview {
  readonly kind: TaskDeliveryKind
  readonly amountRaw: string
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
}

export function createTaskFundingLoop(
  input: Readonly<{
    loopId: string
    scope: TaskPeaScope
    taskSequence: number
    solanaChainId?: string
    evmChainId?: string
    evmPay?: 'zec'
    shieldAsset?: TaskFundingAsset
    zcashQuoteId?: string
    principal: TaskFundingAsset
    gas: TaskFundingAsset | null
    release: TaskFundingRelease
    slippageBps: number
    reviewFingerprint: string
    reviewExpiresAt: number
    drill?: Readonly<{ legIndex: number }>
    legs: readonly Readonly<{
      legIndex: number
      address: string
      deliveries: readonly TaskFundingDeliveryReview[]
    }>[]
    now: number
  }>
): TaskFundingLoop {
  return parseTaskFundingLoop({
    ...(input.drill ? { drill: input.drill } : {}),
    schemaVersion: 1,
    loopId: input.loopId,
    scope: input.scope,
    taskSequence: input.taskSequence,
    ...(input.solanaChainId !== undefined ? { solanaChainId: input.solanaChainId } : {}),
    ...(input.evmChainId !== undefined ? { evmChainId: input.evmChainId } : {}),
    ...(input.evmPay !== undefined ? { evmPay: input.evmPay } : {}),
    ...(input.shieldAsset !== undefined ? { shieldAsset: input.shieldAsset } : {}),
    ...(input.zcashQuoteId !== undefined ? { zcashQuoteId: input.zcashQuoteId } : {}),
    principal: input.principal,
    gas: input.gas,
    release: input.release,
    slippageBps: input.slippageBps,
    stage: 'review',
    reviewFingerprint: input.reviewFingerprint,
    reviewExpiresAt: input.reviewExpiresAt,
    createdAt: input.now,
    updatedAt: input.now,
    legs: input.legs.map(leg => ({
      legIndex: leg.legIndex,
      address: leg.address,
      deliveries: leg.deliveries.map(delivery => ({
        ...delivery,
        releaseAt: 0,
        state: 'planned',
        attempts: []
      })),
      transactions: [],
      worked: false,
      unwind: { state: 'idle', deposits: [] }
    }))
  })
}

/**
 * The loop for a BSC task found on chain from the recovery phrase. It starts paused, so nothing
 * moves until the user continues the task, which moves nothing either, or returns it to Shield.
 */
export function createRecoveredTaskFundingLoop(
  input: Readonly<{
    loopId: string
    scope: TaskPeaScope
    taskSequence: number
    evmChainId: string
    principal: TaskFundingAsset
    slippageBps: number
    reviewFingerprint: string
    legs: readonly Readonly<{ legIndex: number; address: string }>[]
    now: number
  }>
): TaskFundingLoop {
  return parseTaskFundingLoop({
    schemaVersion: 1,
    loopId: input.loopId,
    scope: input.scope,
    taskSequence: input.taskSequence,
    evmChainId: input.evmChainId,
    principal: input.principal,
    gas: null,
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: input.slippageBps,
    stage: 'funding',
    reviewFingerprint: input.reviewFingerprint,
    reviewExpiresAt: input.now,
    createdAt: input.now,
    updatedAt: input.now,
    approvedAt: input.now,
    recoveredAt: input.now,
    pause: { since: input.now, missedAt: input.now },
    legs: input.legs.map(leg => ({
      legIndex: leg.legIndex,
      address: leg.address,
      deliveries: [],
      transactions: [],
      worked: false,
      unwind: { state: 'idle', deposits: [] }
    }))
  })
}

/** Everything the user approves; the approval fingerprint is computed over this value. */
export function taskFundingReviewContent(
  loop: Pick<
    TaskFundingLoop,
    | 'scope'
    | 'taskSequence'
    | 'solanaChainId'
    | 'evmChainId'
    | 'evmPay'
    | 'shieldAsset'
    | 'zcashQuoteId'
    | 'principal'
    | 'gas'
    | 'release'
    | 'slippageBps'
    | 'drill'
  > & {
    readonly legs: readonly Readonly<{
      legIndex: number
      address: string
      deliveries: readonly TaskFundingDeliveryReview[]
    }>[]
  }
): unknown {
  return {
    scope: loop.scope,
    taskSequence: loop.taskSequence,
    // Solana reviews keep their original shape, so their fingerprints do not change.
    ...(loop.evmChainId !== undefined
      ? { evmChainId: loop.evmChainId }
      : { solanaChainId: loop.solanaChainId }),
    // Likewise BNB reviews.
    ...(loop.evmPay !== undefined ? { evmPay: loop.evmPay } : {}),
    ...(loop.shieldAsset !== undefined ? { shieldAsset: loop.shieldAsset } : {}),
    ...(loop.zcashQuoteId !== undefined ? { zcashQuoteId: loop.zcashQuoteId } : {}),
    principal: loop.principal,
    gas: loop.gas,
    release: loop.release,
    slippageBps: loop.slippageBps,
    drill: loop.drill ?? null,
    legs: loop.legs.map(leg => ({
      legIndex: leg.legIndex,
      address: leg.address,
      deliveries: leg.deliveries.map(delivery => ({
        kind: delivery.kind,
        amountRaw: delivery.amountRaw,
        expectedOutputRaw: delivery.expectedOutputRaw,
        minimumOutputRaw: delivery.minimumOutputRaw
      }))
    }))
  }
}

/** Starts funding; every delivery gets its release time, which spread release staggers. */
export function approveTaskFundingLoop(
  loop: TaskFundingLoop,
  releaseAt: (legIndex: number, kind: TaskDeliveryKind) => number,
  now: number
): TaskFundingLoop {
  if (loop.stage !== 'review') throw new Error('Task funding loop was already approved')
  if (now >= loop.reviewExpiresAt) throw new Error('Task funding review expired')
  return parseTaskFundingLoop({
    ...loop,
    stage: 'funding',
    approvedAt: now,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(leg => ({
      ...leg,
      deliveries: leg.deliveries.map(delivery => {
        const at = releaseAt(leg.legIndex, delivery.kind)
        if (
          !Number.isSafeInteger(at) ||
          at < now ||
          at > now + Math.max(loop.release.windowMs, 0)
        ) {
          throw new Error('Task delivery release time is outside the approved window')
        }
        return { ...delivery, releaseAt: at }
      })
    }))
  })
}

function withoutWork(leg: TaskFundingLeg): TaskFundingLeg {
  const { work: _work, ...rest } = leg
  return rest
}

function withoutPlannedFunding(leg: TaskFundingLeg): TaskFundingLeg {
  return {
    ...leg,
    deliveries: leg.deliveries.map(delivery =>
      delivery.state === 'planned' ? { ...delivery, state: 'cancelled' } : delivery
    )
  }
}

/**
 * When the loop's earliest scheduled step was due: a planned delivery leaving Shield, a delivery
 * Shield prepared that the wallet has not confirmed, or a requested swap on a leg whose funding has
 * arrived. A swap still waiting for its leg's funding is due once that lands. Null when nothing is
 * scheduled, and for a loop that is not funding or is ending, whose steps cannot run late.
 */
export function taskFundingDueAt(loop: TaskFundingLoop): number | null {
  if (loop.stage !== 'funding' || loop.endRequestedAt !== undefined) return null
  const due = loop.legs.flatMap(leg => {
    const releases = leg.deliveries.flatMap(delivery => {
      const attempt = openAttempt(delivery)
      if (attempt && attempt.submittedAt === undefined) return [attempt.preparedAt]
      return delivery.state === 'planned' ? [delivery.releaseAt] : []
    })
    const arrived = leg.deliveries
      .find(delivery => delivery.kind === 'principal')
      ?.attempts.find(attempt => attempt.outcome === 'arrived')?.settledAt
    return leg.work && arrived !== undefined
      ? [...releases, Math.max(leg.work.after, arrived)]
      : releases
  })
  return due.length > 0 ? Math.min(...due) : null
}

/**
 * Pauses a loop whose next step is due `pauseAfterMs` or more ago; any other loop comes back as
 * it is. A pause stays until the user continues or ends the task, whatever the threshold is later.
 */
export function pauseLateTaskFunding(
  loop: TaskFundingLoop,
  now: number,
  pauseAfterMs: number
): TaskFundingLoop {
  const missedAt = taskFundingDueAt(loop)
  if (loop.pause || missedAt === null || now - missedAt < pauseAfterMs) return loop
  return parseTaskFundingLoop({
    ...loop,
    pause: { since: now, missedAt },
    updatedAt: Math.max(now, loop.updatedAt)
  })
}

/**
 * Continues a paused loop. Each planned delivery leaves at its new time, which `releaseAt` gives per
 * leg inside the approved window from now, and a requested swap may go from now. The gaps between
 * task addresses still apply.
 */
export function resumeTaskFunding(
  loop: TaskFundingLoop,
  releaseAt: (legIndex: number) => number,
  now: number
): TaskFundingLoop {
  if (loop.stage !== 'funding' || !loop.pause) throw new Error('Task funding loop is not paused')
  const { pause: _pause, ...running } = loop
  return parseTaskFundingLoop({
    ...running,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(leg => ({
      ...leg,
      deliveries: leg.deliveries.map(delivery => {
        if (delivery.state !== 'planned') return delivery
        const at = releaseAt(leg.legIndex)
        if (
          !Number.isSafeInteger(at) ||
          at < now ||
          at > now + Math.max(loop.release.windowMs, 0)
        ) {
          throw new Error('Task delivery release time is outside the approved window')
        }
        return { ...delivery, releaseAt: at }
      }),
      ...(leg.work ? { work: { ...leg.work, after: Math.max(leg.work.after, now) } } : {})
    }))
  })
}

/**
 * Records the user's choice to end the task and return its money to Shield. Funding that has not
 * left Shield is cancelled and requested swaps are dropped. The return starts once nothing is in
 * flight; until then each pass applies this again, so a delivery that falls back to planned is
 * cancelled too. An ending loop with nothing left to cancel comes back unchanged.
 */
export function requestTaskFundingEnd(loop: TaskFundingLoop, now: number): TaskFundingLoop {
  if (loop.stage !== 'funding') throw new Error('Task funding loop is not funding')
  if (
    loop.endRequestedAt !== undefined &&
    loop.legs.every(
      leg => !leg.work && leg.deliveries.every(delivery => delivery.state !== 'planned')
    )
  ) {
    return loop
  }
  const { pause: _pause, ...ending } = loop
  return parseTaskFundingLoop({
    ...ending,
    endRequestedAt: loop.endRequestedAt ?? now,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(leg => withoutWork(withoutPlannedFunding(leg)))
  })
}

/**
 * Starts returning the given task addresses to Shield, or every one not returning yet, while the
 * others keep trading. Each must have no funding or transaction in flight; its funding still in
 * Shield is cancelled and a swap it was asked for is dropped. `startAfter` holds, per leg index,
 * the earliest time that leg may begin. The task is returning once every address is.
 */
export function startTaskFundingUnwind(
  loop: TaskFundingLoop,
  now: number,
  startAfter: ReadonlyMap<number, number> = new Map(),
  legIndexes: readonly number[] = loop.legs
    .filter(leg => leg.unwind.state === 'idle')
    .map(leg => leg.legIndex),
  // A withdrawal: these legs keep their tokens and trade on once their deposit settles.
  keep = false
): TaskFundingLoop {
  if (loop.stage !== 'funding') throw new Error('Task funding loop is not funding')
  if (keep && loop.endRequestedAt !== undefined) throw new Error('This task is returning to Shield')
  for (const legIndex of legIndexes) {
    const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
    if (!leg) throw new Error('Task funding leg does not exist')
    if (leg.unwind.state !== 'idle') throw new Error('Task leg is already returning')
    if (leg.pending || leg.deliveries.some(delivery => delivery.state === 'submitted')) {
      throw new Error('Task funding loop still has deliveries or swaps in flight')
    }
  }
  const legs = loop.legs.map(leg => {
    if (!legIndexes.includes(leg.legIndex)) return leg
    const after = startAfter.get(leg.legIndex)
    return {
      ...(keep ? leg : withoutWork(withoutPlannedFunding(leg))),
      unwind: { state: 'active' as const, deposits: [], ...(keep ? { keep: true as const } : {}) },
      ...(after !== undefined && after > now ? { unwindAfter: after } : {})
    }
  })
  return withUnwindStage(loop, legs, now)
}

// The loop returns as a whole once every leg is returning for good; a withdrawal keeps it funding.
function withUnwindStage(
  loop: TaskFundingLoop,
  legs: readonly TaskFundingLeg[],
  now: number
): TaskFundingLoop {
  const { pause: _pause, ...returning } = loop
  return parseTaskFundingLoop({
    ...(legs.every(leg => leg.unwind.state !== 'idle' && !leg.unwind.keep)
      ? { ...returning, stage: 'unwinding', unwindStartedAt: now }
      : loop),
    updatedAt: Math.max(now, loop.updatedAt),
    legs
  })
}

/**
 * Ends a leg's withdrawal once its deposit settled: the leg trades on with what it kept. When the
 * task was ended meanwhile, the leg goes on to return everything instead.
 */
export function finishTaskWithdrawal(
  loop: TaskFundingLoop,
  legIndex: number,
  now: number
): TaskFundingLoop {
  const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
  if (!leg || !leg.unwind.keep || leg.unwind.state !== 'swept' || leg.pending) {
    throw new Error('Task leg has no settled withdrawal')
  }
  const { unwindAfter: _after, ...kept } = leg
  const deposit = leg.unwind.deposits.at(-1)
  const sweep = [...leg.transactions]
    .reverse()
    .find(record => record.kind === 'sweep' && record.outcome === 'confirmed')
  // One that found nothing above the gas it keeps swept nothing, and leaves the last one in place.
  const rest: Omit<TaskFundingLeg, 'unwindAfter'> =
    deposit?.settledOutputRaw && sweep
      ? {
          ...kept,
          lastWithdrawal: {
            signature: sweep.signature,
            amountRaw: deposit.amountRaw,
            settledOutputRaw: deposit.settledOutputRaw,
            settledAt: now
          }
        }
      : kept
  const finished: TaskFundingLeg =
    loop.endRequestedAt === undefined
      ? { ...rest, unwind: { state: 'idle', deposits: [] } }
      : { ...rest, unwind: { state: 'active', deposits: leg.unwind.deposits } }
  return withUnwindStage(
    loop,
    loop.legs.map(candidate => (candidate.legIndex === legIndex ? finished : candidate)),
    now
  )
}

/** Records a top-up from Zcash that was just sent to a leg that trades. */
export function addTaskTopUp(
  loop: TaskFundingLoop,
  legIndex: number,
  topUp: Omit<
    TaskTopUp,
    'outcome' | 'settledAt' | 'failureStatus' | 'transactionHash' | 'receivedRaw' | 'arrivedAt'
  >,
  now: number
): TaskFundingLoop {
  if (loop.stage !== 'funding' || loop.endRequestedAt !== undefined) {
    throw new Error('Only a task that trades can be topped up')
  }
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const topUps = leg.topUps ?? []
      if (leg.unwind.state !== 'idle') throw new Error('This task address is returning to Shield')
      if (topUps.some(item => item.quoteId === topUp.quoteId)) {
        throw new Error('This top-up was already sent')
      }
      // Settled top-ups beyond the limit are dropped, oldest first; one in flight never is.
      const kept = [...topUps]
      while (kept.length >= MAX_TASK_LEG_TOP_UPS && kept[0]!.outcome !== undefined) kept.shift()
      if (kept.length >= MAX_TASK_LEG_TOP_UPS) throw new Error('Too many top-ups are in flight')
      return { ...leg, topUps: [...kept, topUp] }
    },
    now
  )
}

/** Records how a top-up ended: arrived on the leg, or refunded to the Zcash account. */
export function settleTaskTopUp(
  loop: TaskFundingLoop,
  legIndex: number,
  quoteId: string,
  settlement: TaskDeliverySettlement,
  now: number
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const topUps = leg.topUps ?? []
      const index = topUps.findIndex(item => item.quoteId === quoteId)
      const topUp = topUps[index]
      if (!topUp || topUp.outcome !== undefined) throw new Error('Task top-up is not in flight')
      const settled: TaskTopUp =
        settlement.outcome === 'arrived'
          ? {
              ...topUp,
              outcome: 'arrived',
              settledAt: now,
              transactionHash: settlement.transactionHash,
              receivedRaw: settlement.receivedRaw,
              arrivedAt: settlement.arrivedAt
            }
          : { ...topUp, outcome: 'failed', settledAt: now, failureStatus: settlement.failureStatus }
      return { ...leg, topUps: topUps.map((item, at) => (at === index ? settled : item)) }
    },
    now
  )
}

export function closeTaskFundingLoop(loop: TaskFundingLoop, now: number): TaskFundingLoop {
  if (loop.stage !== 'unwinding' || loop.legs.some(leg => leg.unwind.state !== 'retired')) {
    throw new Error('Task funding loop still has live legs')
  }
  return parseTaskFundingLoop({
    ...loop,
    stage: 'closed',
    closedAt: now,
    updatedAt: Math.max(now, loop.updatedAt)
  })
}

function openAttempt(delivery: TaskDelivery): TaskDeliveryAttempt | undefined {
  const last = delivery.attempts.at(-1)
  return last && last.outcome === undefined ? last : undefined
}

export function isTerminalDelivery(delivery: TaskDelivery): boolean {
  return delivery.state !== 'planned' && delivery.state !== 'submitted'
}

/** A leg's principal funding while it is still in Shield: planned, or prepared and not yet sent. */
export function principalInShield(leg: TaskFundingLeg): TaskDelivery | null {
  const principal = leg.deliveries.find(delivery => delivery.kind === 'principal')
  if (!principal) return null
  const attempt = openAttempt(principal)
  const unsent = attempt !== undefined && attempt.submittedAt === undefined
  return principal.state === 'planned' || unsent ? principal : null
}

/**
 * About when the last of the loop's funding lands, with the wallet unlocked until then; null when
 * none is on its way.
 */
export function estimateFundingEnd(loop: TaskFundingLoop, now: number): number | null {
  const waiting = loop.legs.filter(leg => !leg.deliveries.every(isTerminalDelivery))
  if (waiting.length === 0) return null
  const releases = waiting.flatMap(leg =>
    leg.deliveries.flatMap(delivery => (delivery.state === 'planned' ? [delivery.releaseAt] : []))
  )
  // Spread funding lands one leg at a time; any other lands together.
  const before = loop.release.mode === 'spread' ? waiting.length - 1 : 0
  return (
    Math.max(now + before * TASK_FUNDING_SPREAD_STEP_ESTIMATE_MS, ...releases) +
    TASK_FUNDING_SPREAD_STEP_ESTIMATE_MS
  )
}

/** Opens the next attempt; a new attempt only exists once every earlier one failed. */
export function openTaskDeliveryAttempt(
  delivery: TaskDelivery,
  fundingPlanId: string,
  now: number
): TaskDelivery {
  if (delivery.state !== 'planned' || openAttempt(delivery)) {
    throw new Error('Task delivery already has an attempt in flight')
  }
  if (delivery.attempts.length >= TASK_FUNDING_MAX_DELIVERY_ATTEMPTS) {
    throw new Error('Task delivery has no attempt left')
  }
  return freezeDelivery({
    ...delivery,
    state: 'submitted',
    attempts: [...delivery.attempts, { fundingPlanId, preparedAt: now }]
  })
}

export function markTaskDeliverySubmitted(delivery: TaskDelivery, now: number): TaskDelivery {
  const attempt = openAttempt(delivery)
  if (delivery.state !== 'submitted' || !attempt || attempt.submittedAt !== undefined) {
    throw new Error('Task delivery has no unsent attempt')
  }
  return freezeDelivery({
    ...delivery,
    attempts: [...delivery.attempts.slice(0, -1), { ...attempt, submittedAt: now }]
  })
}

export type TaskDeliverySettlement =
  | Readonly<{
      outcome: 'arrived'
      transactionHash: string
      receivedRaw: string
      arrivedAt: number
    }>
  | Readonly<{ outcome: 'failed'; failureStatus: string }>

/**
 * Closes the open attempt. Only a settled failure, whose funds never left Shield or returned to it,
 * frees the delivery for another attempt; arrived and refunded are terminal.
 */
export function settleTaskDeliveryAttempt(
  delivery: TaskDelivery,
  settlement: TaskDeliverySettlement,
  now: number
): TaskDelivery {
  const attempt = openAttempt(delivery)
  if (delivery.state !== 'submitted' || !attempt) {
    throw new Error('Task delivery has no attempt to settle')
  }
  const settled: TaskDeliveryAttempt =
    settlement.outcome === 'arrived'
      ? {
          ...attempt,
          outcome: 'arrived',
          settledAt: now,
          transactionHash: settlement.transactionHash,
          receivedRaw: settlement.receivedRaw,
          arrivedAt: settlement.arrivedAt
        }
      : { ...attempt, outcome: 'failed', settledAt: now, failureStatus: settlement.failureStatus }
  const attempts = [...delivery.attempts.slice(0, -1), settled]
  // ZEC that 1Click could not deliver goes back to the Zcash account; only the user sends it again.
  const state: TaskDeliveryState =
    settlement.outcome === 'arrived'
      ? 'arrived'
      : attempts.length < TASK_FUNDING_MAX_DELIVERY_ATTEMPTS && !isZcashAttempt(attempt)
        ? 'planned'
        : 'refunded'
  return freezeDelivery({
    ...delivery,
    state,
    attempts,
    releaseAt: state === 'planned' ? Math.max(now, delivery.releaseAt) : delivery.releaseAt
  })
}

function replaceLeg(
  loop: TaskFundingLoop,
  legIndex: number,
  update: (leg: TaskFundingLeg) => TaskFundingLeg,
  now: number
): TaskFundingLoop {
  const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
  if (!leg) throw new Error('Task funding leg does not exist')
  return parseTaskFundingLoop({
    ...loop,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(candidate =>
      candidate.legIndex === legIndex ? update(candidate) : candidate
    )
  })
}

export function updateTaskDelivery(
  loop: TaskFundingLoop,
  legIndex: number,
  kind: TaskDeliveryKind,
  update: (delivery: TaskDelivery) => TaskDelivery,
  now: number
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const index = leg.deliveries.findIndex(delivery => delivery.kind === kind)
      if (index < 0) throw new Error('Task delivery does not exist')
      return {
        ...leg,
        deliveries: leg.deliveries.map((delivery, current) =>
          current === index ? update(delivery) : delivery
        )
      }
    },
    now
  )
}

/**
 * Records a leg's transaction before it is sent, while the leg can still send it: a trade or work
 * swap while the loop is funding, a transaction of the return while the leg is returning. An
 * approval lets one sale through, so it names that sale and goes out only while the sale could.
 */
export function recordTaskPendingTransaction(
  loop: TaskFundingLoop,
  legIndex: number,
  pending: TaskPendingTransaction,
  now: number,
  sale?: 'trade' | 'swap-back'
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      if (leg.pending) throw new Error('Task leg already has a transaction in flight')
      const kind = pending.kind === 'approve' ? sale : pending.kind
      if (!kind) throw new Error('Task leg approval does not name its sale')
      const fundingStage = isFundingSwap(kind)
      // A paused or ending task sends no swap, and neither does an address returning to Shield.
      const trading =
        loop.stage === 'funding' &&
        !loop.pause &&
        loop.endRequestedAt === undefined &&
        leg.unwind.state === 'idle'
      if (fundingStage ? !trading : leg.unwind.state !== 'active') {
        throw new Error('Task leg cannot send this transaction now')
      }
      if (pending.kind === 'work-swap' && leg.worked) {
        throw new Error('Task leg already completed its swap')
      }
      // A requested work swap stops waiting once it goes out.
      const sending = pending.kind === 'work-swap' ? withoutWork(leg) : leg
      const token = pending.outputMint
      if (!token || leg.heldTokens?.includes(token)) return { ...sending, pending }
      if ((leg.heldTokens?.length ?? 0) >= MAX_TASK_LEG_HELD_TOKENS) {
        throw new Error('This task address already holds as many tokens as it can track')
      }
      return { ...sending, pending, heldTokens: [...(leg.heldTokens ?? []), token] }
    },
    now
  )
}

/**
 * Adds tokens the user named to the ones each task address sells back on its return, as the chain
 * cannot list what an address holds: a task found on chain bought them on another device.
 */
export function nameTaskHeldTokens(
  loop: TaskFundingLoop,
  held: ReadonlyMap<number, readonly string[]>,
  now: number
): TaskFundingLoop {
  if (held.size === 0) return loop
  return parseTaskFundingLoop({
    ...loop,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(leg => {
      const named = held.get(leg.legIndex)
      if (!named) return leg
      const heldTokens = [...new Set([...(leg.heldTokens ?? []), ...named])]
      if (heldTokens.length > MAX_TASK_LEG_HELD_TOKENS) {
        throw new Error('This task address already holds as many tokens as it can track')
      }
      return { ...leg, heldTokens }
    })
  })
}

/**
 * Forgets the in-flight transaction no node took: it never left the wallet, so it has no outcome to
 * record. A token its buy listed stays listed, and the return finds none of it to sell.
 */
export function discardTaskPendingTransaction(
  loop: TaskFundingLoop,
  legIndex: number,
  signature: string,
  now: number
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      if (leg.pending?.signature !== signature) {
        throw new Error('Task leg transaction does not match its pending transaction')
      }
      const { pending: _discarded, ...rest } = leg
      return rest
    },
    now
  )
}

/**
 * Records how the in-flight transaction ended. A confirmed sweep leaves the leg waiting for its
 * Shield deposit to settle; anything else returns the leg to planning from fresh chain state.
 */
export function resolveTaskPendingTransaction(
  loop: TaskFundingLoop,
  legIndex: number,
  record: TaskTransactionRecord,
  now: number
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const pending = leg.pending
      if (!pending || pending.signature !== record.signature || pending.kind !== record.kind) {
        throw new Error('Task leg transaction does not match its pending transaction')
      }
      const { pending: _resolved, ...rest } = leg
      const confirmedSweep = record.kind === 'sweep' && record.outcome === 'confirmed'
      const worked = leg.worked || (isFundingSwap(record.kind) && record.outcome === 'confirmed')
      return {
        // A leg that has swapped needs no work swap any more.
        ...(worked ? withoutWork(rest) : rest),
        transactions: [...leg.transactions, record],
        worked,
        unwind: confirmedSweep
          ? {
              ...leg.unwind,
              state: 'depositing',
              deposits: [
                ...leg.unwind.deposits,
                { depositId: pending.depositId!, amountRaw: pending.amountRaw! }
              ]
            }
          : leg.unwind
      }
    },
    now
  )
}

export function settleTaskSweepDeposit(
  loop: TaskFundingLoop,
  legIndex: number,
  settlement: Readonly<{
    depositId: string
    outcome: 'settled' | 'refunded' | 'failed'
    settledOutputRaw?: string
  }>,
  now: number
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const deposit = leg.unwind.deposits.at(-1)
      if (
        leg.unwind.state !== 'depositing' ||
        !deposit ||
        deposit.depositId !== settlement.depositId ||
        deposit.outcome !== undefined
      ) {
        throw new Error('Task leg has no sweep deposit to settle')
      }
      const deposits = [
        ...leg.unwind.deposits.slice(0, -1),
        {
          ...deposit,
          outcome: settlement.outcome,
          ...(settlement.settledOutputRaw ? { settledOutputRaw: settlement.settledOutputRaw } : {})
        }
      ]
      const keep = leg.unwind.keep ? { keep: true as const } : {}
      if (settlement.outcome === 'settled') {
        return { ...leg, unwind: { state: 'swept', deposits, ...keep } }
      }
      // The refund returns the swept SOL to the leg, which then plans a new sweep from chain state.
      return deposits.length < TASK_FUNDING_MAX_SWEEP_ATTEMPTS
        ? { ...leg, unwind: { state: 'active', deposits, ...keep } }
        : {
            ...leg,
            unwind: { state: 'blocked', deposits, blockedReason: 'refunded-repeatedly', ...keep }
          }
    },
    now
  )
}

export function transitionTaskUnwind(
  loop: TaskFundingLoop,
  legIndex: number,
  to: Exclude<TaskUnwindState, 'idle' | 'depositing'>,
  now: number,
  blockedReason?: TaskUnwindBlockReason
): TaskFundingLoop {
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      const from = leg.unwind.state
      const allowed =
        (to === 'active' &&
          (from === 'idle' ||
            from === 'swept' ||
            (from === 'blocked' && leg.unwind.blockedReason !== 'refunded-repeatedly'))) ||
        (to === 'swept' &&
          from === 'active' &&
          (leg.unwind.deposits.at(-1)?.outcome ?? 'settled') === 'settled') ||
        (to === 'retired' && from === 'swept') ||
        (to === 'blocked' && from === 'active')
      if (!allowed || leg.pending) {
        throw new Error(`Task leg unwind cannot move from ${from} to ${to}`)
      }
      if (to === 'active' && from === 'idle' && !leg.deliveries.every(isTerminalDelivery)) {
        throw new Error('Task leg is still being funded')
      }
      if ((to === 'blocked') !== (blockedReason !== undefined)) {
        throw new Error('Task leg block reason is invalid')
      }
      return {
        ...leg,
        unwind: {
          state: to,
          deposits: leg.unwind.deposits,
          ...(blockedReason ? { blockedReason } : {}),
          ...(leg.unwind.keep ? { keep: true as const } : {})
        }
      }
    },
    now
  )
}

/** The steps of a leg's own transactions that the workbench's chain evidence compares across legs. */
export type TaskStep = 'swap' | 'send'

/**
 * The compared step a leg transaction shows on chain: a sweep sends funds out, and every EVM
 * contract call, approvals included, is a swap. On Solana a swap out of SOL moves SOL into the
 * leg's wrapped SOL account, which the evidence counts; work swaps and trades go out apart whichever
 * way they swap. A Solana swap back to SOL or an account close during the return moves no SOL out
 * of the leg, so nothing compares it.
 */
export function taskStep(family: TaskFundingFamily, kind: TaskTransactionKind): TaskStep | null {
  if (kind === 'sweep') return 'send'
  return family === 'evm' || kind === 'work-swap' || kind === 'trade' ? 'swap' : null
}

/**
 * The earliest time a leg may send its next transaction of `step`: the minimum gap after the
 * latest confirmed one of any other leg, 0 when there is none, and null while another leg has one
 * in flight. A confirmed transaction counts from when the wallet saw it settle, which is after it
 * landed, so the gap holds between block times whatever the clock difference.
 */
export function taskStepOpensAt(
  loop: TaskFundingLoop,
  legIndex: number,
  step: TaskStep
): number | null {
  const family = taskFundingFamily(loop)
  let latest: number | null = null
  for (const leg of loop.legs) {
    if (leg.legIndex === legIndex) continue
    if (leg.pending && taskStep(family, leg.pending.kind) === step) return null
    for (const record of leg.transactions) {
      // Failed and expired transactions move nothing on chain.
      if (record.outcome === 'confirmed' && taskStep(family, record.kind) === step) {
        latest = Math.max(latest ?? record.at, record.at)
      }
    }
  }
  return latest === null ? 0 : latest + TASK_STEP_GAP_MIN_MS
}

/**
 * The earliest time a leg's spread funding may leave Shield: the minimum gap after the latest
 * delivery to any other leg arrived, 0 when none has, and null while another leg's delivery is in
 * flight, since nobody knows when it lands. An arrival counts from when the wallet saw it, which is
 * after it landed, and funds cannot land before they leave, so the gap holds between block times
 * whatever the clock difference or how long the deposit service takes.
 */
export function taskFundingOpensAt(loop: TaskFundingLoop, legIndex: number): number | null {
  let latest: number | null = null
  for (const leg of loop.legs) {
    if (leg.legIndex === legIndex) continue
    for (const delivery of leg.deliveries) {
      if (delivery.state === 'submitted') return null
      for (const attempt of delivery.attempts) {
        // A failed attempt delivered nothing.
        if (attempt.outcome === 'arrived' && attempt.settledAt !== undefined) {
          latest = Math.max(latest ?? attempt.settledAt, attempt.settledAt)
        }
      }
    }
  }
  return latest === null ? 0 : latest + TASK_STEP_GAP_MIN_MS
}

/**
 * Holds a leg's planned deliveries until `until`, when they are checked again before leaving
 * Shield. Each delivery quotes afresh when it leaves, so holding it past the approved window is safe.
 */
export function deferTaskFunding(
  loop: TaskFundingLoop,
  legIndex: number,
  until: number,
  now: number
): TaskFundingLoop {
  if (!Number.isSafeInteger(until) || until <= now) {
    throw new Error('Task funding must wait until a later time')
  }
  if (loop.stage !== 'funding') throw new Error('Task funding loop is not funding')
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      if (!leg.deliveries.some(delivery => delivery.state === 'planned')) {
        throw new Error('Task leg has no funding left to hold')
      }
      return {
        ...leg,
        deliveries: leg.deliveries.map(delivery =>
          delivery.state === 'planned'
            ? { ...delivery, releaseAt: Math.max(delivery.releaseAt, until) }
            : delivery
        )
      }
    },
    now
  )
}

/**
 * Asks every leg that has neither swapped nor asked to yet to swap `shareBps` of the principal it
 * receives. A leg still being funded swaps once its funding arrives; one whose funding stayed in
 * Shield has nothing to swap.
 */
export function requestTaskWork(
  loop: TaskFundingLoop,
  shareBps: number,
  now: number
): TaskFundingLoop {
  if (loop.stage !== 'funding' || loop.endRequestedAt !== undefined) {
    throw new Error('Task funding loop is not funding')
  }
  if (
    !Number.isSafeInteger(shareBps) ||
    shareBps < TASK_WORK_SHARE_MIN_BPS ||
    shareBps > TASK_WORK_SHARE_MAX_BPS
  ) {
    throw new Error('Swap share is invalid')
  }
  return parseTaskFundingLoop({
    ...loop,
    updatedAt: Math.max(now, loop.updatedAt),
    legs: loop.legs.map(leg =>
      leg.worked ||
      leg.work ||
      leg.unwind.state !== 'idle' ||
      leg.pending?.kind === 'work-swap' ||
      leg.deliveries.some(
        delivery =>
          delivery.kind === 'principal' &&
          (delivery.state === 'refunded' || delivery.state === 'cancelled')
      )
        ? leg
        : { ...leg, work: { after: now, shareBps } }
    )
  })
}

/** Holds a leg's requested work swap until `until`, when it is checked again. */
export function deferTaskWork(
  loop: TaskFundingLoop,
  legIndex: number,
  until: number,
  now: number
): TaskFundingLoop {
  if (!Number.isSafeInteger(until) || until <= now) {
    throw new Error('Task leg swap must wait until a later time')
  }
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      if (!leg.work || leg.pending) throw new Error('Task leg swap cannot wait now')
      return { ...leg, work: { ...leg.work, after: until } }
    },
    now
  )
}

/** Drops a leg's requested work swap, as when it could not go out; asking again requests it anew. */
export function cancelTaskWork(
  loop: TaskFundingLoop,
  legIndex: number,
  now: number
): TaskFundingLoop {
  return replaceLeg(loop, legIndex, withoutWork, now)
}

/** Holds an active leg's return until `until`, when it plans its next step from chain again. */
export function deferTaskUnwind(
  loop: TaskFundingLoop,
  legIndex: number,
  until: number,
  now: number
): TaskFundingLoop {
  if (!Number.isSafeInteger(until) || until <= now) {
    throw new Error('Task leg return must wait until a later time')
  }
  return replaceLeg(
    loop,
    legIndex,
    leg => {
      if (leg.unwind.state !== 'active' || leg.pending) {
        throw new Error('Task leg return cannot wait now')
      }
      return { ...leg, unwindAfter: until }
    },
    now
  )
}

export interface TaskLegTokenAccount {
  readonly address: string
  readonly mint: string
  readonly program: 'legacy' | 'token2022'
  readonly amountRaw: string
  readonly decimals: number
  readonly isNative: boolean
  readonly state: 'uninitialized' | 'initialized' | 'frozen'
}

export type TaskUnwindAction =
  | Readonly<{ kind: 'swap-back'; account: TaskLegTokenAccount }>
  | Readonly<{ kind: 'close'; accounts: readonly TaskLegTokenAccount[] }>
  | Readonly<{ kind: 'sweep'; lamports: string }>
  | Readonly<{ kind: 'empty' }>
  | Readonly<{ kind: 'blocked'; reason: TaskUnwindBlockReason }>

/**
 * Decides a leg's next unwind step from chain state. Tokens go back to SOL first, then every token
 * account closes so its rent returns to the leg, and only then does the whole SOL balance leave:
 * sweeping earlier would strand rent that closing returns afterwards.
 */
export function planTaskUnwindAction(
  input: Readonly<{
    lamports: string
    tokenAccounts: readonly TaskLegTokenAccount[]
    sweepFeeLamports: string
  }>
): TaskUnwindAction {
  const accounts = [...input.tokenAccounts].sort((left, right) =>
    left.address < right.address ? -1 : left.address > right.address ? 1 : 0
  )
  if (accounts.some(account => account.state !== 'initialized')) {
    return Object.freeze({ kind: 'blocked', reason: 'token-account-locked' })
  }
  const funded = accounts.find(account => !account.isNative && BigInt(account.amountRaw) > 0n)
  if (funded) return Object.freeze({ kind: 'swap-back', account: funded })
  if (accounts.length > 0) {
    // Closing a wrapped SOL account unwraps its balance into the leg, so it needs no swap.
    return Object.freeze({
      kind: 'close',
      accounts: Object.freeze(accounts.slice(0, TASK_FUNDING_MAX_CLOSE_ACCOUNTS))
    })
  }
  if (BigInt(input.lamports) === 0n) return Object.freeze({ kind: 'empty' })
  const lamports = solanaSweepLamports(input.lamports, input.sweepFeeLamports)
  return lamports === null
    ? Object.freeze({ kind: 'blocked', reason: 'dust' })
    : Object.freeze({ kind: 'sweep', lamports })
}

// ---- Parsing ----------------------------------------------------------------------------------

const MAX_TIMESTAMP = Number.MAX_SAFE_INTEGER

function readTimestamp(value: unknown, label: string): number {
  return readSafeInteger(value, label, MAX_TIMESTAMP)
}

function readOptional<T>(
  record: Record<string, unknown>,
  key: string,
  parse: (value: unknown) => T
): Partial<Record<string, T>> {
  return record[key] === undefined ? {} : { [key]: parse(record[key]) }
}

function readPositiveRaw(value: unknown, label: string): string {
  const raw = readUnsignedDecimal(value, label)
  if (raw === '0') throw new Error(`${label} must be positive`)
  return raw
}

function readSignedRaw(value: unknown, label: string): string {
  const raw = readString(value, label, 80)
  if (!/^-?(?:0|[1-9][0-9]{0,77})$/.test(raw) || raw === '-0') {
    throw new Error(`${label} must be a signed decimal string`)
  }
  return raw
}

function readSolanaAddress(value: unknown, label: string): string {
  try {
    return parseSolanaPublicKey(readString(value, label, 44))
  } catch {
    throw new Error(`${label} is invalid`)
  }
}

function readLabel(value: unknown, label: string, maximum = 160): string {
  const parsed = readString(value, label, maximum)
  if (/[\u0000-\u001f\u007f-\u009f]/.test(parsed)) throw new Error(`${label} is invalid`)
  return parsed
}

function readEvmAddress(value: unknown, label: string): string {
  const address = readString(value, label, 42)
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`${label} is invalid`)
  return address
}

function readAddress(value: unknown, label: string, family: TaskFundingFamily): string {
  return family === 'evm' ? readEvmAddress(value, label) : readSolanaAddress(value, label)
}

function readSignature(value: unknown, label: string, family: TaskFundingFamily): string {
  if (family === 'evm') {
    const hash = readString(value, label, 66)
    if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error(`${label} is invalid`)
    return hash
  }
  const signature = readString(value, label, 88)
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) throw new Error(`${label} is invalid`)
  return signature
}

function parseTaskFundingAsset(
  value: unknown,
  label: string,
  family: TaskFundingFamily
): TaskFundingAsset {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['assetId', 'protocolAssetId', 'chainName', 'symbol', 'decimals', 'mint'],
    [],
    label
  )
  return Object.freeze({
    assetId: readLabel(record.assetId, `${label}.assetId`, 256),
    protocolAssetId: readLabel(record.protocolAssetId, `${label}.protocolAssetId`, 256),
    chainName: readLabel(record.chainName, `${label}.chainName`, 64),
    symbol: readLabel(record.symbol, `${label}.symbol`, 32),
    decimals: readSafeInteger(record.decimals, `${label}.decimals`, 36),
    mint: record.mint === null ? null : readAddress(record.mint, `${label}.mint`, family)
  })
}

function parseAttempt(value: unknown, label: string): TaskDeliveryAttempt {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['fundingPlanId', 'preparedAt'],
    [
      'submittedAt',
      'outcome',
      'settledAt',
      'failureStatus',
      'transactionHash',
      'receivedRaw',
      'arrivedAt'
    ],
    label
  )
  const attempt: TaskDeliveryAttempt = Object.freeze({
    fundingPlanId: readLabel(record.fundingPlanId, `${label}.fundingPlanId`),
    preparedAt: readTimestamp(record.preparedAt, `${label}.preparedAt`),
    ...readOptional(record, 'submittedAt', item => readTimestamp(item, `${label}.submittedAt`)),
    ...readOptional(record, 'outcome', item =>
      readLiteral(item, ['arrived', 'failed'] as const, `${label}.outcome`)
    ),
    ...readOptional(record, 'settledAt', item => readTimestamp(item, `${label}.settledAt`)),
    ...readOptional(record, 'failureStatus', item => readLabel(item, `${label}.failureStatus`, 64)),
    ...readOptional(record, 'transactionHash', item =>
      readLabel(item, `${label}.transactionHash`, 128)
    ),
    ...readOptional(record, 'receivedRaw', item => readPositiveRaw(item, `${label}.receivedRaw`)),
    ...readOptional(record, 'arrivedAt', item => readTimestamp(item, `${label}.arrivedAt`))
  }) as TaskDeliveryAttempt
  const arrived = attempt.outcome === 'arrived'
  if (
    (attempt.outcome === undefined) !== (attempt.settledAt === undefined) ||
    arrived !==
      (attempt.transactionHash !== undefined &&
        attempt.receivedRaw !== undefined &&
        attempt.arrivedAt !== undefined) ||
    (attempt.outcome === 'failed') !== (attempt.failureStatus !== undefined) ||
    (arrived && attempt.submittedAt === undefined)
  ) {
    throw new Error(`${label} settlement is inconsistent`)
  }
  return attempt
}

function parseTaskDelivery(value: unknown, label: string): TaskDelivery {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    [
      'kind',
      'amountRaw',
      'expectedOutputRaw',
      'minimumOutputRaw',
      'releaseAt',
      'state',
      'attempts'
    ],
    [],
    label
  )
  const attempts = readArray(
    record.attempts,
    `${label}.attempts`,
    (item, index) => parseAttempt(item, `${label}.attempts[${index}]`),
    TASK_FUNDING_MAX_DELIVERY_ATTEMPTS
  )
  const delivery: TaskDelivery = Object.freeze({
    kind: readLiteral(record.kind, TASK_DELIVERY_KINDS, `${label}.kind`),
    amountRaw: readPositiveRaw(record.amountRaw, `${label}.amountRaw`),
    expectedOutputRaw: readPositiveRaw(record.expectedOutputRaw, `${label}.expectedOutputRaw`),
    minimumOutputRaw: readPositiveRaw(record.minimumOutputRaw, `${label}.minimumOutputRaw`),
    releaseAt: readTimestamp(record.releaseAt, `${label}.releaseAt`),
    state: readLiteral(record.state, TASK_DELIVERY_STATES, `${label}.state`),
    attempts
  })
  const last = attempts.at(-1)
  const earlierFailed = attempts.slice(0, -1).every(attempt => attempt.outcome === 'failed')
  const consistent =
    earlierFailed &&
    (delivery.state === 'planned' || delivery.state === 'cancelled'
      ? attempts.length < TASK_FUNDING_MAX_DELIVERY_ATTEMPTS &&
        (last === undefined || last.outcome === 'failed')
      : delivery.state === 'submitted'
        ? last !== undefined && last.outcome === undefined
        : delivery.state === 'arrived'
          ? last?.outcome === 'arrived'
          : (attempts.length === TASK_FUNDING_MAX_DELIVERY_ATTEMPTS ||
              (last !== undefined && isZcashAttempt(last))) &&
            last?.outcome === 'failed')
  if (!consistent) throw new Error(`${label} state does not match its attempts`)
  if (BigInt(delivery.minimumOutputRaw) > BigInt(delivery.expectedOutputRaw)) {
    throw new Error(`${label} minimum output exceeds its expected output`)
  }
  return delivery
}

function parsePending(
  value: unknown,
  label: string,
  family: TaskFundingFamily
): TaskPendingTransaction {
  const record = readRecord(value, label)
  const evm = family === 'evm'
  assertExactKeys(
    record,
    [
      'kind',
      'signature',
      'signedTransaction',
      evm ? 'nonce' : 'lastValidBlockHeight',
      'sentAt',
      'feeLamports'
    ],
    ['amountRaw', 'mint', 'depositId', ...(evm ? ['outputMint'] : [])],
    label
  )
  const signedTransaction = readString(
    record.signedTransaction,
    `${label}.signedTransaction`,
    evm ? 16_384 : 1_644
  )
  if (evm && !/^0x(?:[0-9a-f]{2})+$/.test(signedTransaction)) {
    throw new Error(`${label}.signedTransaction is invalid`)
  }
  const pending: TaskPendingTransaction = Object.freeze({
    kind: readLiteral(record.kind, TASK_TRANSACTION_KINDS, `${label}.kind`),
    signature: readSignature(record.signature, `${label}.signature`, family),
    signedTransaction,
    ...(evm
      ? { nonce: readSafeInteger(record.nonce, `${label}.nonce`) }
      : {
          lastValidBlockHeight: readSafeInteger(
            record.lastValidBlockHeight,
            `${label}.lastValidBlockHeight`,
            MAX_TIMESTAMP
          )
        }),
    sentAt: readTimestamp(record.sentAt, `${label}.sentAt`),
    feeLamports: readUnsignedDecimal(record.feeLamports, `${label}.feeLamports`, MAX_UINT64),
    ...readOptional(record, 'amountRaw', item => readPositiveRaw(item, `${label}.amountRaw`)),
    ...readOptional(record, 'mint', item => readAddress(item, `${label}.mint`, family)),
    ...readOptional(record, 'outputMint', item => readAddress(item, `${label}.outputMint`, family)),
    ...readOptional(record, 'depositId', item => readLabel(item, `${label}.depositId`))
  }) as TaskPendingTransaction
  if ((pending.kind === 'sweep') !== (pending.depositId !== undefined)) {
    throw new Error(`${label} deposit does not match its kind`)
  }
  if (pending.kind === 'sweep' && pending.amountRaw === undefined) {
    throw new Error(`${label} sweep amount is missing`)
  }
  return pending
}

function parseTransactionRecord(
  value: unknown,
  label: string,
  family: TaskFundingFamily
): TaskTransactionRecord {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['kind', 'signature', 'outcome', 'feeLamports', 'at'],
    ['nativeDeltaRaw'],
    label
  )
  return Object.freeze({
    kind: readLiteral(record.kind, TASK_TRANSACTION_KINDS, `${label}.kind`),
    signature: readSignature(record.signature, `${label}.signature`, family),
    outcome: readLiteral(
      record.outcome,
      ['confirmed', 'failed', 'expired'] as const,
      `${label}.outcome`
    ),
    feeLamports: readUnsignedDecimal(record.feeLamports, `${label}.feeLamports`, MAX_UINT64),
    ...readOptional(record, 'nativeDeltaRaw', item =>
      readSignedRaw(item, `${label}.nativeDeltaRaw`)
    ),
    at: readTimestamp(record.at, `${label}.at`)
  }) as TaskTransactionRecord
}

function parseUnwind(value: unknown, label: string): TaskLegUnwind {
  const record = readRecord(value, label)
  assertExactKeys(record, ['state', 'deposits'], ['blockedReason', 'keep'], label)
  const deposits = readArray(
    record.deposits,
    `${label}.deposits`,
    (item, index) => {
      const itemLabel = `${label}.deposits[${index}]`
      const deposit = readRecord(item, itemLabel)
      assertExactKeys(
        deposit,
        ['depositId', 'amountRaw'],
        ['outcome', 'settledOutputRaw'],
        itemLabel
      )
      const parsed = Object.freeze({
        depositId: readLabel(deposit.depositId, `${itemLabel}.depositId`),
        amountRaw: readPositiveRaw(deposit.amountRaw, `${itemLabel}.amountRaw`),
        ...readOptional(deposit, 'outcome', outcome =>
          readLiteral(outcome, ['settled', 'refunded', 'failed'] as const, `${itemLabel}.outcome`)
        ),
        ...readOptional(deposit, 'settledOutputRaw', output =>
          readPositiveRaw(output, `${itemLabel}.settledOutputRaw`)
        )
      }) as TaskSweepDeposit
      if (parsed.settledOutputRaw !== undefined && parsed.outcome !== 'settled') {
        throw new Error(`${itemLabel} settlement is inconsistent`)
      }
      return parsed
    },
    TASK_FUNDING_MAX_SWEEP_ATTEMPTS
  )
  const unwind: TaskLegUnwind = Object.freeze({
    state: readLiteral(record.state, TASK_UNWIND_STATES, `${label}.state`),
    deposits,
    ...readOptional(record, 'blockedReason', item =>
      readLiteral(item, TASK_UNWIND_BLOCK_REASONS, `${label}.blockedReason`)
    ),
    ...readOptional(record, 'keep', item => {
      if (item !== true) throw new Error(`${label}.keep is invalid`)
      return true as const
    })
  }) as TaskLegUnwind
  const last = deposits.at(-1)
  const open = deposits.filter(deposit => deposit.outcome === undefined)
  if (
    (unwind.state === 'blocked') !== (unwind.blockedReason !== undefined) ||
    open.length > 1 ||
    (open.length === 1 && last?.outcome !== undefined) ||
    (unwind.state === 'depositing') !== (open.length === 1) ||
    ((unwind.state === 'swept' || unwind.state === 'retired') &&
      last !== undefined &&
      last.outcome !== 'settled') ||
    (unwind.state === 'idle' && (deposits.length > 0 || unwind.keep !== undefined)) ||
    (unwind.state === 'retired' && unwind.keep !== undefined)
  ) {
    throw new Error(`${label} state does not match its deposits`)
  }
  return unwind
}

function parseLeg(
  value: unknown,
  label: string,
  hasGas: boolean,
  family: TaskFundingFamily,
  recovered: boolean
): TaskFundingLeg {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['legIndex', 'address', 'deliveries', 'transactions', 'worked', 'unwind'],
    [
      'pending',
      'unwindAfter',
      'work',
      ...(family === 'evm' ? ['heldTokens', 'topUps', 'lastWithdrawal'] : [])
    ],
    label
  )
  const deliveries = readArray(
    record.deliveries,
    `${label}.deliveries`,
    (item, index) => parseTaskDelivery(item, `${label}.deliveries[${index}]`),
    2
  )
  const kinds = deliveries.map(delivery => delivery.kind).join(',')
  if (kinds !== (recovered ? '' : hasGas ? 'principal,gas' : 'principal')) {
    throw new Error(`${label} deliveries do not match the loop assets`)
  }
  const leg: TaskFundingLeg = Object.freeze({
    legIndex: readSafeInteger(record.legIndex, `${label}.legIndex`, MAX_TASK_PEA_LEGS - 1),
    address: readAddress(record.address, `${label}.address`, family),
    deliveries,
    ...readOptional(record, 'pending', item => parsePending(item, `${label}.pending`, family)),
    transactions: readArray(
      record.transactions,
      `${label}.transactions`,
      (item, index) => parseTransactionRecord(item, `${label}.transactions[${index}]`, family),
      256
    ),
    worked: readBoolean(record.worked, `${label}.worked`),
    ...readOptional(record, 'work', item => parseLegWork(item, `${label}.work`)),
    unwind: parseUnwind(record.unwind, `${label}.unwind`),
    ...readOptional(record, 'unwindAfter', item => readTimestamp(item, `${label}.unwindAfter`)),
    ...readOptional(record, 'heldTokens', item => {
      const tokens = readArray(
        item,
        `${label}.heldTokens`,
        (token, index) => readAddress(token, `${label}.heldTokens[${index}]`, family),
        MAX_TASK_LEG_HELD_TOKENS
      )
      if (new Set(tokens).size !== tokens.length) {
        throw new Error(`${label}.heldTokens repeats a token`)
      }
      return Object.freeze(tokens)
    }),
    ...readOptional(record, 'topUps', item => {
      const topUps = readArray(
        item,
        `${label}.topUps`,
        (topUp, index) => parseTopUp(topUp, `${label}.topUps[${index}]`),
        MAX_TASK_LEG_TOP_UPS
      )
      if (new Set(topUps.map(topUp => topUp.quoteId)).size !== topUps.length) {
        throw new Error(`${label}.topUps repeats a quote`)
      }
      return Object.freeze(topUps)
    }),
    ...readOptional(record, 'lastWithdrawal', item =>
      parseWithdrawal(item, `${label}.lastWithdrawal`, family)
    )
  }) as TaskFundingLeg
  if (
    leg.pending &&
    !isFundingSwap(leg.pending.kind) &&
    !(leg.pending.kind === 'approve' && leg.unwind.state === 'idle') &&
    leg.unwind.state !== 'active'
  ) {
    throw new Error(`${label} has an unwind transaction outside the active unwind`)
  }
  if (leg.work && (leg.worked || leg.pending?.kind === 'work-swap')) {
    throw new Error(`${label} asks for a swap it already made`)
  }
  return leg
}

function parseTopUp(value: unknown, label: string): TaskTopUp {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['quoteId', 'amountRaw', 'expectedOutputRaw', 'minimumOutputRaw', 'sentAt'],
    ['outcome', 'settledAt', 'failureStatus', 'transactionHash', 'receivedRaw', 'arrivedAt'],
    label
  )
  const topUp: TaskTopUp = Object.freeze({
    quoteId: readLabel(record.quoteId, `${label}.quoteId`),
    amountRaw: readPositiveRaw(record.amountRaw, `${label}.amountRaw`),
    expectedOutputRaw: readPositiveRaw(record.expectedOutputRaw, `${label}.expectedOutputRaw`),
    minimumOutputRaw: readPositiveRaw(record.minimumOutputRaw, `${label}.minimumOutputRaw`),
    sentAt: readTimestamp(record.sentAt, `${label}.sentAt`),
    ...readOptional(record, 'outcome', item =>
      readLiteral(item, ['arrived', 'failed'] as const, `${label}.outcome`)
    ),
    ...readOptional(record, 'settledAt', item => readTimestamp(item, `${label}.settledAt`)),
    ...readOptional(record, 'failureStatus', item => readLabel(item, `${label}.failureStatus`, 64)),
    ...readOptional(record, 'transactionHash', item =>
      readLabel(item, `${label}.transactionHash`, 128)
    ),
    ...readOptional(record, 'receivedRaw', item => readPositiveRaw(item, `${label}.receivedRaw`)),
    ...readOptional(record, 'arrivedAt', item => readTimestamp(item, `${label}.arrivedAt`))
  }) as TaskTopUp
  const arrived = topUp.outcome === 'arrived'
  if (
    (topUp.outcome === undefined) !== (topUp.settledAt === undefined) ||
    arrived !==
      (topUp.transactionHash !== undefined &&
        topUp.receivedRaw !== undefined &&
        topUp.arrivedAt !== undefined) ||
    (topUp.outcome === 'failed') !== (topUp.failureStatus !== undefined) ||
    BigInt(topUp.minimumOutputRaw) > BigInt(topUp.expectedOutputRaw)
  ) {
    throw new Error(`${label} settlement is inconsistent`)
  }
  return topUp
}

function parseWithdrawal(value: unknown, label: string, family: TaskFundingFamily): TaskWithdrawal {
  const record = readRecord(value, label)
  assertExactKeys(record, ['signature', 'amountRaw', 'settledOutputRaw', 'settledAt'], [], label)
  return Object.freeze({
    signature: readSignature(record.signature, `${label}.signature`, family),
    amountRaw: readPositiveRaw(record.amountRaw, `${label}.amountRaw`),
    settledOutputRaw: readPositiveRaw(record.settledOutputRaw, `${label}.settledOutputRaw`),
    settledAt: readTimestamp(record.settledAt, `${label}.settledAt`)
  })
}

function parseLegWork(value: unknown, label: string): TaskLegWork {
  const record = readRecord(value, label)
  assertExactKeys(record, ['after', 'shareBps'], [], label)
  const shareBps = readSafeInteger(record.shareBps, `${label}.shareBps`, TASK_WORK_SHARE_MAX_BPS)
  if (shareBps < TASK_WORK_SHARE_MIN_BPS) throw new Error(`${label}.shareBps is too small`)
  return Object.freeze({ after: readTimestamp(record.after, `${label}.after`), shareBps })
}

/**
 * A loop stored while its task was handed to a server, which development builds once did, is the
 * funded one it was before.
 */
function withoutHandOver(record: Record<string, unknown>): Record<string, unknown> {
  if (record.stage !== 'delegated') return record
  const { delegation: _delegation, ...funded } = record
  return { ...funded, stage: 'funding' }
}

export function parseTaskFundingLoop(value: unknown): TaskFundingLoop {
  const label = 'task funding loop'
  const record = withoutHandOver(readRecord(value, label))
  assertExactKeys(
    record,
    [
      'schemaVersion',
      'loopId',
      'scope',
      'taskSequence',
      'principal',
      'gas',
      'release',
      'slippageBps',
      'stage',
      'reviewFingerprint',
      'reviewExpiresAt',
      'createdAt',
      'updatedAt',
      'legs'
    ],
    [
      'solanaChainId',
      'evmChainId',
      'evmPay',
      'shieldAsset',
      'zcashQuoteId',
      'approvedAt',
      'pause',
      'endRequestedAt',
      'recoveredAt',
      'unwindStartedAt',
      'closedAt',
      'drill'
    ],
    label
  )
  readLiteral(record.schemaVersion, [1], `${label}.schemaVersion`)
  const release = readRecord(record.release, `${label}.release`)
  assertExactKeys(release, ['mode', 'windowMs'], [], `${label}.release`)
  const mode = readLiteral(release.mode, ['immediate', 'spread'] as const, `${label}.release.mode`)
  const windowMs = readSafeInteger(
    release.windowMs,
    `${label}.release.windowMs`,
    TASK_FUNDING_MAX_SPREAD_WINDOW_MS
  )
  if ((mode === 'immediate') !== (windowMs === 0)) {
    throw new Error(`${label}.release window does not match its mode`)
  }
  if ((record.solanaChainId === undefined) === (record.evmChainId === undefined)) {
    throw new Error(`${label} must name exactly one chain`)
  }
  const family: TaskFundingFamily = record.evmChainId !== undefined ? 'evm' : 'solana'
  const chain =
    family === 'evm'
      ? { evmChainId: readString(record.evmChainId, `${label}.evmChainId`, 64) }
      : { solanaChainId: readString(record.solanaChainId, `${label}.solanaChainId`, 64) }
  if (
    chain.solanaChainId !== undefined &&
    !/^solana:[1-9A-HJ-NP-Za-km-z]{32}$/.test(chain.solanaChainId)
  ) {
    throw new Error(`${label}.solanaChainId is invalid`)
  }
  if (chain.evmChainId !== undefined && !/^eip155:[1-9][0-9]{0,9}$/.test(chain.evmChainId)) {
    throw new Error(`${label}.evmChainId is invalid`)
  }
  if (record.evmPay !== undefined && family !== 'evm') {
    throw new Error(`${label} pays in bnbZEC on a chain without it`)
  }
  const gas = record.gas === null ? null : parseTaskFundingAsset(record.gas, `${label}.gas`, family)
  const fingerprint = readString(record.reviewFingerprint, `${label}.reviewFingerprint`, 64)
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error(`${label}.reviewFingerprint is invalid`)
  const loop: TaskFundingLoop = Object.freeze({
    schemaVersion: 1,
    loopId: readLabel(record.loopId, `${label}.loopId`, 80),
    scope: parseTaskPeaScope(record.scope),
    taskSequence: readSafeInteger(record.taskSequence, `${label}.taskSequence`, MAX_BIP32_INDEX),
    ...chain,
    ...readOptional(record, 'evmPay', item =>
      readLiteral(item, ['zec'] as const, `${label}.evmPay`)
    ),
    ...readOptional(record, 'shieldAsset', item =>
      parseTaskFundingAsset(item, `${label}.shieldAsset`, family)
    ),
    ...readOptional(record, 'zcashQuoteId', item => readLabel(item, `${label}.zcashQuoteId`)),
    principal: parseTaskFundingAsset(record.principal, `${label}.principal`, family),
    gas,
    release: Object.freeze({ mode, windowMs }),
    slippageBps: readSafeInteger(record.slippageBps, `${label}.slippageBps`, 10_000),
    stage: readLiteral(record.stage, TASK_FUNDING_LOOP_STAGES, `${label}.stage`),
    reviewFingerprint: fingerprint,
    reviewExpiresAt: readTimestamp(record.reviewExpiresAt, `${label}.reviewExpiresAt`),
    createdAt: readTimestamp(record.createdAt, `${label}.createdAt`),
    updatedAt: readTimestamp(record.updatedAt, `${label}.updatedAt`),
    ...readOptional(record, 'approvedAt', item => readTimestamp(item, `${label}.approvedAt`)),
    ...readOptional(record, 'pause', item => {
      const pause = readRecord(item, `${label}.pause`)
      assertExactKeys(pause, ['since', 'missedAt'], [], `${label}.pause`)
      return Object.freeze({
        since: readTimestamp(pause.since, `${label}.pause.since`),
        missedAt: readTimestamp(pause.missedAt, `${label}.pause.missedAt`)
      })
    }),
    ...readOptional(record, 'endRequestedAt', item =>
      readTimestamp(item, `${label}.endRequestedAt`)
    ),
    ...readOptional(record, 'recoveredAt', item => readTimestamp(item, `${label}.recoveredAt`)),
    ...readOptional(record, 'unwindStartedAt', item =>
      readTimestamp(item, `${label}.unwindStartedAt`)
    ),
    ...readOptional(record, 'closedAt', item => readTimestamp(item, `${label}.closedAt`)),
    ...readOptional(record, 'drill', item => {
      const drill = readRecord(item, `${label}.drill`)
      assertExactKeys(drill, ['legIndex'], [], `${label}.drill`)
      return Object.freeze({
        legIndex: readSafeInteger(drill.legIndex, `${label}.drill.legIndex`, MAX_TASK_PEA_LEGS - 1)
      })
    }),
    legs: readArray(
      record.legs,
      `${label}.legs`,
      (item, index) =>
        parseLeg(
          item,
          `${label}.legs[${index}]`,
          gas !== null,
          family,
          record.recoveredAt !== undefined
        ),
      TASK_FUNDING_MAX_LEGS
    )
  }) as TaskFundingLoop
  if (loop.principal.mint === null && loop.gas !== null) {
    throw new Error(`${label} sends separate SOL for fees although its principal is SOL`)
  }
  if (loop.gas !== null && loop.gas.mint !== null) {
    throw new Error(`${label} fee asset must be SOL`)
  }
  // EVM loops fund legs with the native coin only, which also pays their fees.
  if (family === 'evm' && (loop.gas !== null || loop.principal.mint !== null)) {
    throw new Error(`${label} on an EVM chain must send only its native coin`)
  }
  if (
    loop.shieldAsset !== undefined &&
    (family !== 'evm' ||
      loop.shieldAsset.mint !== null ||
      loop.shieldAsset.protocolAssetId === loop.principal.protocolAssetId ||
      loop.recoveredAt !== undefined)
  ) {
    throw new Error(`${label} Shield coin does not match its loop`)
  }
  if (
    loop.zcashQuoteId !== undefined &&
    (loop.shieldAsset === undefined ||
      loop.drill !== undefined ||
      loop.legs.length !== 1 ||
      loop.release.mode !== 'immediate')
  ) {
    throw new Error(`${label} Zcash funding does not match its loop`)
  }
  if (loop.updatedAt < loop.createdAt || loop.legs.length === 0) {
    throw new Error(`${label} is incomplete`)
  }
  if (loop.drill && !loop.legs.some(leg => leg.legIndex === loop.drill?.legIndex)) {
    throw new Error(`${label} drills a leg it does not have`)
  }
  // Only a BSC task found on chain has a loop without deliveries, and it was never reviewed here.
  if (
    loop.recoveredAt !== undefined &&
    (family !== 'evm' || loop.stage === 'review' || loop.drill !== undefined)
  ) {
    throw new Error(`${label} recovery does not match its loop`)
  }
  if (
    new Set(loop.legs.map(leg => leg.legIndex)).size !== loop.legs.length ||
    new Set(loop.legs.map(leg => leg.address)).size !== loop.legs.length
  ) {
    throw new Error(`${label} repeats a leg`)
  }
  const started = loop.stage !== 'review'
  const unwinding = loop.stage === 'unwinding' || loop.stage === 'closed'
  if (
    started !== (loop.approvedAt !== undefined) ||
    unwinding !== (loop.unwindStartedAt !== undefined) ||
    (loop.stage === 'closed') !== (loop.closedAt !== undefined)
  ) {
    throw new Error(`${label} timestamps do not match its stage`)
  }
  if (
    (loop.pause && (loop.stage !== 'funding' || loop.endRequestedAt !== undefined)) ||
    (!started && loop.endRequestedAt !== undefined)
  ) {
    throw new Error(`${label} pause or end does not match its stage`)
  }
  for (const leg of loop.legs) {
    if (!started && leg.deliveries.some(delivery => delivery.attempts.length > 0)) {
      throw new Error(`${label} sent funds before approval`)
    }
    // Each address returns once its own funding settled; the task returns once all of them do.
    const returning = leg.unwind.state !== 'idle'
    if (
      (returning && (!started || !leg.deliveries.every(isTerminalDelivery))) ||
      (unwinding && !returning)
    ) {
      throw new Error(`${label} started an unwind early`)
    }
    if (returning && isFundingSwap(leg.pending?.kind)) {
      throw new Error(`${label} swaps while unwinding`)
    }
    if (leg.work && (loop.stage !== 'funding' || returning)) {
      throw new Error(`${label} asks for a swap outside funding`)
    }
    if (loop.stage === 'closed' && leg.unwind.state !== 'retired') {
      throw new Error(`${label} closed with a live leg`)
    }
    if (leg.unwind.keep && loop.stage !== 'funding') {
      throw new Error(`${label} withdraws outside funding`)
    }
    if (leg.topUps && !started) throw new Error(`${label} topped up before approval`)
  }
  return loop
}
