import {
  taskPeaAccountKey,
  type TaskPeaLeg,
  type TaskPeaScope,
  type TaskPeaTask
} from '@/core/accounts/task-pea'
import { parseAssetId } from '@/core/chains/registry'
import type { SolanaTransactionSummary as SigningSolanaTransactionSummary } from '@/core/keyring/domain/signing-summary'
import {
  fingerprintDirectConfidentialApproval,
  getConfidentialAvailableForAsset,
  type ConfidentialFundingPlan,
  type ConfidentialFundingPreview,
  type ConfidentialFundingReview,
  type CreateExternalShieldDepositInput,
  type ExternalShieldDeposit
} from '@/core/services/confidential-funding'
import {
  addTaskTopUp,
  approveTaskFundingLoop,
  assertTaskLegTransaction,
  cancelTaskWork,
  closeTaskFundingLoop,
  computeTaskFundingFriction,
  createRecoveredTaskFundingLoop,
  createTaskFundingLoop,
  deferTaskFunding,
  deferTaskUnwind,
  deferTaskWork,
  discardTaskPendingTransaction,
  findUnsafeTaskFundingAmounts,
  finishTaskWithdrawal,
  isZcashAttempt,
  markTaskDeliverySubmitted,
  nameTaskHeldTokens,
  openTaskDeliveryAttempt,
  parseTaskFundingLoop,
  pauseLateTaskFunding,
  planTaskUnwindAction,
  recordTaskPendingTransaction,
  requestTaskFundingEnd,
  requestTaskWork,
  resolveTaskPendingTransaction,
  resumeTaskFunding,
  settleTaskDeliveryAttempt,
  settleTaskSweepDeposit,
  settleTaskTopUp,
  splitTaskFundingAmount,
  spreadReleaseOffsets,
  startTaskFundingUnwind,
  taskFundingChainId,
  taskFundingFamily,
  taskFundingOpensAt,
  summarizeTaskFundingLatency,
  taskFundingReviewContent,
  taskFundingRoundUnit,
  taskStepOpensAt,
  transitionTaskUnwind,
  updateTaskDelivery,
  TASK_FUNDING_LOOP_STORAGE_PREFIX,
  TASK_FUNDING_MAX_LEGS,
  TASK_FUNDING_MAX_SPREAD_WINDOW_MS,
  TASK_STEP_GAP_MAX_MS,
  TASK_STEP_GAP_MIN_MS,
  TASK_WORK_SHARE_MAX_BPS,
  TASK_WORK_SHARE_MIN_BPS,
  TASK_ZCASH_PLAN_PREFIX,
  type RandomBytes,
  type TaskDelivery,
  type TaskDeliveryKind,
  type TaskDeliverySettlement,
  type TaskFundingAsset,
  type TaskFundingFamily,
  type TaskFundingFriction,
  type TaskFundingLatencySummary,
  type TaskFundingLeg,
  type TaskFundingLoop,
  type TaskLegTokenAccount,
  type TaskLegTransactionExpectation,
  type TaskPendingTransaction,
  type TaskStep,
  type TaskTransactionKind,
  type TaskTransactionRecord
} from '@/core/services/task-funding'
import type {
  SolanaSignatureStatus,
  SolanaTransactionSummary as ChainSolanaTransactionSummary
} from '@/infrastructure/chains/solana/solana-rpc-types'
import {
  buildSolanaCloseAccountsTransaction,
  buildSolanaSweepTransaction,
  solanaSweepFee
} from '@/infrastructure/chains/solana/solana-task-transactions'
import { SerialTaskQueue } from '@/lib/async-utils'
import { MAX_BIP32_INDEX } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import type {
  TaskTokenInfo,
  TaskTokenInfoReader
} from '@/core/services/task-funding/jupiter-tokens'
import { WRAPPED_SOL_MINT } from '@/core/services/task-funding/jupiter-swap'
import {
  buildTaskWalletTask,
  isTaskWalletsLoop,
  shouldReadTaskLeg,
  taskStatus,
  type TaskLegHoldings,
  type TaskWalletsOverview
} from '@/core/services/task-funding/task-wallets'
import type { PrepareConfidentialFundingInput } from './confidential-funding-coordinator'
import {
  assertEvmLegSummary,
  assertEvmSweepSummary,
  assertEvmTaskCall,
  buildEvmLegTransaction,
  EVM_NATIVE_TRANSFER_GAS,
  EVM_TOKEN_DUST,
  EVM_USDT_RESIDUE_MIN,
  EVM_ZEC_RESIDUE_MIN,
  EVM_ZEC_SPENDERS,
  estimateEvmGasLimit,
  evmReturnGas,
  EvmTradeRefusedError,
  FOUR_MEME_BSC,
  normalizeEvmToken,
  planEvmApprove,
  planEvmTrade,
  planEvmUsdtSale,
  planEvmZecPurchase,
  planEvmZecSale,
  readEvmTokenAllowance,
  readEvmTokenBalance,
  readEvmTokenDecimals,
  createTokenVenueCache,
  EvmTransactionRejectedError,
  type EvmCallPlan,
  type EvmTradePlan,
  type TokenVenueCache
} from '@noir-wallet/bsc-trade'
import type { TaskFundingEvmPort } from './task-funding-evm'
import type { RestoredTaskPeaTasks } from './task-pea'
import { scanEvmTaskSequences, TASK_RECOVERY_LEGS } from './task-recovery'

// A ZEC task's leg keeps this much gas in BNB when it swaps the rest into bnbZEC, for its
// approvals, its trades and its return, priced at no less than BSC's usual lowest gas price.
const ZEC_LEG_KEEP_GAS = 4_000_000n
const ZEC_KEEP_GAS_PRICE_MIN = 100_000_000n
// The swap into bnbZEC takes less gas than this, headroom included.
const ZEC_SWAP_GAS = 400_000n
// A leg whose swap into bnbZEC failed this often stops trying, and says so.
const MAX_ZEC_SWAP_FAILURES = 2
// A swap from Zcash still waiting this long after its quote expired is given up on: 1Click refunds
// a deposit it cannot fill to the Zcash account.
const ZCASH_FUNDING_STALE_MS = 2 * 60 * 60_000
const ZCASH_FUNDING_SLIPPAGE_BPS = 100
const ZEC_NOT_READY = 'is still swapping its BNB into ZEC; try again shortly'
const ALLOWANCE_SET = 2n ** 255n

// A prepared Shield quote may pay out up to 1% less than the approved preview before the attempt
// is abandoned and quoted again.
const QUOTE_DRIFT_BPS = 100n
// Reviews must be approved promptly: immediate release executes at approval time.
const REVIEW_LIFETIME_MS = 15 * 60_000
// A task found on chain sells back at the slippage every task the workbench funds returns with.
const RECOVERED_SLIPPAGE_BPS = 100
const MAX_SLIPPAGE_BPS = 500
const MAX_PREVIEW_ROUNDS = 3
const OBSERVE_INTERVAL_MS = 30_000
const SWEEP_RETRY_BACKOFF_MS = 5 * 60_000
// Longer than any Solana blockhash validity window (about 150 blocks, 60 to 90 seconds).
const PENDING_EXPIRY_GRACE_MS = 2 * 60_000
// A trade usually lands within a few blocks. Until then the wallet looks each second, so the page,
// and a sale waiting on its approval, learn of it right away rather than at the next pass.
const PENDING_WATCH_INTERVAL_MS = 1_000
const PENDING_WATCH_MS = 60_000
// While watching, the transaction is sent again every this many looks.
const PENDING_WATCH_RESEND_LOOKS = 3
// A node may answer from before a transaction it already has the receipt of. The step after it is
// taken only once the node counts it, looked for this many times, and is left to a pass otherwise.
const LANDED_NONCE_LOOKS = 5
// The workbench reads a task's holdings each time it polls, and polls every second while trades
// land, so a read of a loop's legs answers every poll for this long after it came back.
const HOLDINGS_REUSE_MS = 1_000
const DRILL_HOLD_MS = 2 * 60_000
// The coordinator's message for a plan it no longer stores.
const SHIELD_PLAN_NOT_FOUND = 'Confidential funding plan was not found'
const EVM_TRANSACTION_REFUSED = 'No BSC node accepted this transaction, so nothing was sent'

export interface TaskFundingContext {
  readonly scope: TaskPeaScope
  readonly solanaChainId: string
  // The task chains enabled on the account. A task acts only while its own chain is.
  readonly families: readonly TaskFundingFamily[]
}

export interface TaskFundingShieldPort {
  refreshBalances(
    scope: Readonly<{ network: 'mainnet' | 'testnet'; keyDomainId: string; accountId: string }>,
    authorize: boolean
  ): Promise<readonly Readonly<{ tokenId: string; available: string }>[]>
  preview(input: PrepareConfidentialFundingInput): Promise<ConfidentialFundingPreview>
  prepare(input: PrepareConfidentialFundingInput): Promise<ConfidentialFundingReview>
  confirm(planId: string, approvalFingerprint: string): Promise<ConfidentialFundingPlan>
  getPlan(planId: string): Promise<ConfidentialFundingPlan>
  cancel(planId: string): Promise<void>
  createExternalDeposit(input: CreateExternalShieldDepositInput): Promise<ExternalShieldDeposit>
  refreshExternalDeposit(depositId: string, force?: boolean): Promise<ExternalShieldDeposit>
}

export interface TaskFundingChainPort {
  getBalance(address: string): Promise<string>
  getTokenAccounts(owner: string): Promise<readonly TaskLegTokenAccount[]>
  getLatestBlockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>>
  getBlockHeight(): Promise<number>
  getSignatureStatus(signature: string): Promise<SolanaSignatureStatus>
  getTransactionSummary(
    signature: string,
    owner: string
  ): Promise<ChainSolanaTransactionSummary | null>
  broadcast(transactionBase64: string): Promise<string>
  // Associated token accounts of the leg that a swap may fund, such as wrapped SOL.
  ownTokenAccounts(owner: string): readonly string[]
}

export interface TaskFundingLegSigner {
  sign(
    input: Readonly<{
      scope: TaskPeaScope
      appId: string
      chainId: string
      transaction: string
      check: (summary: SigningSolanaTransactionSummary) => void
    }>
  ): Promise<Readonly<{ signedTransaction: string; signature: string }>>
}

export interface TaskFundingSwapQuote {
  readonly quoteHandle: string
  readonly outAmount: string
  readonly minAmountOut: string
  readonly router: string
}

export interface TaskFundingSwapPort {
  quote(
    input: Readonly<{
      sender: string
      // null is native SOL.
      inputMint: string | null
      outputMint: string | null
      amountIn: string
      slippageBps: number
    }>
  ): Promise<TaskFundingSwapQuote>
  buildTransaction(quoteHandle: string): Promise<string>
}

/** A 1Click quote for ZEC from the user's Zcash account, sent straight to a task address. */
export interface TaskFundingZcashQuote {
  readonly quoteId: string
  // ZEC, in zatoshi.
  readonly amountRaw: string
  // The task address's native coin, in its smallest unit.
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly expiresAt: number
  // The Zcash network fee for sending it, in zatoshi.
  readonly feeRaw: string
}

export interface TaskFundingZcashStatus {
  // 'expired': the Zcash transaction was never mined and no longer can be, so the ZEC never left.
  readonly state: 'pending' | 'success' | 'refunded' | 'failed' | 'expired'
  // The transaction that paid the task address, once 1Click reports it.
  readonly destinationHash?: string
  readonly expiresAt: number
}

export interface TaskFundingZcashPort {
  quote(
    input: Readonly<{
      scope: TaskPeaScope
      recipient: string
      amountRaw: string
      destination: TaskFundingAsset
      slippageBps: number
    }>
  ): Promise<TaskFundingZcashQuote>
  // Sends the quoted ZEC from the account's shielded balance. Rejects only when nothing was sent.
  send(scope: TaskPeaScope, quoteId: string): Promise<void>
  status(scope: TaskPeaScope, quoteId: string): Promise<TaskFundingZcashStatus>
}

export interface TaskFundingTasksPort {
  createTask(
    input: Readonly<{
      scope: TaskPeaScope
      scene: TaskPeaTask['scene']
      legFamilies: readonly ('solana' | 'evm')[]
      isUsed?: (taskSequence: number, addresses: readonly string[]) => Promise<boolean>
    }>
  ): Promise<TaskPeaTask>
  listTasks(scope: TaskPeaScope): Promise<readonly TaskPeaTask[]>
  retireLegs(
    scope: TaskPeaScope,
    taskSequence: number,
    legIndexes: readonly number[],
    isEmpty: (leg: TaskPeaLeg) => Promise<boolean>
  ): Promise<TaskPeaTask>
  deriveEvmLegs(
    scope: TaskPeaScope,
    taskSequences: readonly number[],
    legCount: number
  ): Promise<readonly (readonly string[])[]>
  restoreTasks(
    scope: TaskPeaScope,
    found: readonly Readonly<{ taskSequence: number; addresses: readonly string[] }>[],
    nextSequence: number
  ): Promise<RestoredTaskPeaTasks>
  // Notes that the account's tasks were looked for on chain from the first task number.
  markSearched(scope: TaskPeaScope): Promise<void>
}

export interface TaskRecoveryResult {
  readonly scannedFrom: number
  readonly scannedThrough: number
  // Task numbers stored by this search, as tasks found on chain.
  readonly found: readonly number[]
  // The task number the account's next task gets.
  readonly nextSequence: number
}

export interface TaskFundingLoopStore {
  get(loopId: string): Promise<TaskFundingLoop | null>
  list(): Promise<readonly TaskFundingLoop[]>
  put(loop: TaskFundingLoop): Promise<void>
  update(
    loopId: string,
    update: (loop: TaskFundingLoop) => TaskFundingLoop
  ): Promise<TaskFundingLoop>
  delete(loopId: string): Promise<void>
}

// One queue for every store instance: alarms and page requests write the same loop keys.
const loopWrites = new SerialTaskQueue()

export class ChromeTaskFundingLoopStore implements TaskFundingLoopStore {
  private key(loopId: string): string {
    return `${TASK_FUNDING_LOOP_STORAGE_PREFIX}${encodeURIComponent(loopId)}`
  }

  async get(loopId: string): Promise<TaskFundingLoop | null> {
    const key = this.key(loopId)
    const value = (await chrome.storage.local.get(key))[key]
    return value === undefined ? null : parseTaskFundingLoop(value)
  }

  async list(): Promise<readonly TaskFundingLoop[]> {
    const stored = await chrome.storage.local.get(null)
    return Object.freeze(
      Object.entries(stored)
        .filter(([key]) => key.startsWith(TASK_FUNDING_LOOP_STORAGE_PREFIX))
        // A loop tracks funds on chain, so a record that fails to parse is surfaced, not skipped.
        .map(([, value]) => parseTaskFundingLoop(value))
        .sort((left, right) => right.createdAt - left.createdAt)
    )
  }

  put(loop: TaskFundingLoop): Promise<void> {
    const parsed = parseTaskFundingLoop(loop)
    return loopWrites.run(async () => {
      const key = this.key(parsed.loopId)
      if ((await chrome.storage.local.get(key))[key] !== undefined) {
        throw new Error('Task funding loop already exists')
      }
      await chrome.storage.local.set({ [key]: parsed })
    })
  }

  update(
    loopId: string,
    update: (loop: TaskFundingLoop) => TaskFundingLoop
  ): Promise<TaskFundingLoop> {
    return loopWrites.run(async () => {
      const key = this.key(loopId)
      const value = (await chrome.storage.local.get(key))[key]
      if (value === undefined) throw new Error('Task funding loop does not exist')
      const current = parseTaskFundingLoop(value)
      const next = parseTaskFundingLoop(update(current))
      if (next.loopId !== current.loopId || next.taskSequence !== current.taskSequence) {
        throw new Error('Task funding loop update changed its identity')
      }
      await chrome.storage.local.set({ [key]: next })
      return next
    })
  }

  delete(loopId: string): Promise<void> {
    return loopWrites.run(() => chrome.storage.local.remove(this.key(loopId)))
  }

  private removeMatching(matches: (scope: Record<string, unknown>) => boolean): Promise<void> {
    return loopWrites.run(async () => {
      const stored = await chrome.storage.local.get(null)
      const keys = Object.entries(stored).flatMap(([key, value]) => {
        if (!key.startsWith(TASK_FUNDING_LOOP_STORAGE_PREFIX)) return []
        const scope =
          value && typeof value === 'object' && 'scope' in value ? value.scope : undefined
        return scope && typeof scope === 'object' && matches(scope as Record<string, unknown>)
          ? [key]
          : []
      })
      if (keys.length > 0) await chrome.storage.local.remove(keys)
    })
  }

  removeAccount(keyDomainId: string, accountId: string): Promise<void> {
    return this.removeMatching(
      scope => scope.keyDomainId === keyDomainId && scope.accountId === accountId
    )
  }

  removeKeyDomain(keyDomainId: string): Promise<void> {
    return this.removeMatching(scope => scope.keyDomainId === keyDomainId)
  }

  clearAll(): Promise<void> {
    return this.removeMatching(() => true)
  }
}

export interface CreateTaskFundingReviewInput {
  readonly legCount: number
  // bnb funds BSC task legs; sol and usdc fund Solana legs.
  readonly principal: 'sol' | 'usdc' | 'bnb'
  readonly totalRaw: string
  // Only for a token principal: lamports per leg for fees and rent.
  readonly gasLamportsPerLeg?: string
  readonly release: Readonly<{ mode: 'immediate' | 'spread'; windowMs: number }>
  readonly slippageBps: number
  // Holds one leg's first delivery unsigned, then retries it, to exercise the fallback.
  readonly drill?: boolean
  // Funds this existing task, such as one the workbench provisioned, instead of creating one.
  readonly taskSequence?: number
  // A BSC task that trades in bnbZEC.
  readonly evmPay?: 'zec'
  // A BSC task Shield funds from its ZEC: totalRaw is ZEC, which reaches the legs as BNB, and
  // the return lands back in Shield as ZEC.
  readonly source?: 'zec'
}

export interface TaskFundingTradeInput {
  readonly taskSequence: number
  readonly legIndex: number
  // null is native SOL.
  readonly inputMint: string | null
  readonly outputMint: string | null
  readonly amountIn: string
  readonly slippageBps: number
}

export interface TaskFundingTradeResult {
  readonly signature: string
  readonly outAmount: string
  readonly minAmountOut: string
  readonly router: string
  // EVM sells: the leg first had to approve the token, and this transaction is that approval.
  // The sale itself is asked for again once it confirms.
  readonly approval?: true
}

type EvmTradeOutcome = Omit<TaskFundingTradeResult, 'signature'>

// How a look at an in-flight transaction may act besides recording that it landed.
type PendingCheck = Readonly<{ expire: boolean; resend: boolean }>

// Reads a leg's next transaction needs besides its plan, started before the plan is made.
type EvmLegReads = Readonly<{
  gasPrice: Promise<bigint>
  balance: Promise<bigint>
  nonce: Promise<number>
}>

interface EvmTradeSent {
  readonly loop: TaskFundingLoop
  readonly result: EvmTradeOutcome
}

// One read of every leg of a loop, by address; a leg is null when its read failed.
interface LoopHoldingsRead {
  // The legs as they were read: a read made before the wallet recorded a change to them, such as a
  // transaction that landed or a token bought, is not reused.
  readonly key: string
  readonly read: Promise<ReadonlyMap<string, TaskLegHoldings | null>>
  settledAt?: number
}

function tradeOutcome(plan: EvmTradePlan): EvmTradeOutcome {
  return { outAmount: plan.outAmount, minAmountOut: plan.minAmountOut, router: plan.route }
}

export interface TaskFundingLoopView {
  readonly loop: TaskFundingLoop
  readonly latency: TaskFundingLatencySummary
  readonly friction: TaskFundingFriction | null
  readonly notice?: string
  // A ZEC task: the legs that have swapped into bnbZEC and approved what they trade it with.
  readonly zecReady?: readonly number[]
}

export interface TaskFundingLoopServiceOptions {
  readonly store: TaskFundingLoopStore
  readonly loadContext: () => Promise<TaskFundingContext>
  readonly resolveAsset: (kind: 'sol' | 'usdc') => Promise<TaskFundingAsset | null>
  readonly shield: TaskFundingShieldPort
  readonly chain: TaskFundingChainPort
  readonly signer: TaskFundingLegSigner
  readonly swap: TaskFundingSwapPort
  readonly tasks: TaskFundingTasksPort
  // BSC task legs; without it only Solana loops can be created.
  readonly evm?: TaskFundingEvmPort
  // The active account's Zcash funds; without it BSC tasks are funded from Shield only.
  readonly zcash?: TaskFundingZcashPort
  // Names and USD prices for what task addresses hold; the overview still lists holdings without it.
  readonly tokenInfo?: TaskTokenInfoReader
  // Asks to run tick() again no later than the given time.
  readonly scheduleTick: (at: number) => Promise<void>
  // How late a funding loop's next step may run before the loop pauses, as the user set it.
  readonly readPauseAfterMs: () => Promise<number>
  // Waits this long. With it, the wallet watches each trade it sends until it lands instead of
  // leaving it to the next pass.
  readonly wait?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly createId?: () => string
  readonly randomBytes?: RandomBytes
}

function sameScope(left: TaskPeaScope, right: TaskPeaScope): boolean {
  return (
    left.network === right.network &&
    left.keyDomainId === right.keyDomainId &&
    left.accountId === right.accountId &&
    left.accountIndex === right.accountIndex
  )
}

const SWITCH_ACCOUNT = 'Switch back to the account that created this task'

function familyRefusal(context: TaskFundingContext, family: TaskFundingFamily): string | null {
  return context.families.includes(family)
    ? null
    : `Select a recovery phrase account with ${family === 'evm' ? 'BSC' : 'Solana'} enabled`
}

// Why the active account cannot act on a loop now, in words the user can act on; null if it can.
function accountRefusal(loop: TaskFundingLoop, context: TaskFundingContext): string | null {
  return sameScope(loop.scope, context.scope)
    ? familyRefusal(context, taskFundingFamily(loop))
    : SWITCH_ACCOUNT
}

// Nothing was derived, quoted or sent yet, so the user can simply ask again.
const TOKEN_LIST_UNAVAILABLE = 'Token list is temporarily unavailable. Please try again shortly.'

const TASK_NOT_FUNDED = 'The task is not funded'

// Why a task cannot trade now, in words the trader can act on; null when it can.
function taskTradeRefusal(loop: TaskFundingLoop): string | null {
  switch (taskStatus(loop)) {
    case 'created':
      return TASK_NOT_FUNDED
    case 'paused':
      return 'This task is paused. Continue it or return it to Shield'
    case 'ending':
    case 'returning':
    case 'blocked':
      return 'This task is returning to Shield'
    case 'done':
      return 'This task has returned to Shield'
    case 'funding':
    case 'ready':
      return null
  }
}

// Why one of a trading task's addresses cannot trade now; null when it can.
function legTradeRefusal(leg: TaskFundingLeg): string | null {
  if (leg.unwind.keep) {
    return 'This task address is withdrawing to Shield; it trades again once that lands'
  }
  if (leg.unwind.state !== 'idle') return 'This task address is returning to Shield'
  if (leg.pending) return 'This task address is still waiting for a transaction'
  const arrived = leg.deliveries.every(delivery =>
    delivery.attempts.some(attempt => attempt.outcome === 'arrived')
  )
  return arrived ? null : 'Funds have not reached this task address yet'
}

function zecSwapped(leg: TaskFundingLeg): boolean {
  return leg.transactions.some(
    record => record.kind === 'zec-swap' && record.outcome === 'confirmed'
  )
}

// A ZEC task leg swaps its BNB into bnbZEC once funded, and again after each top-up lands.
function zecSwapNeeded(leg: TaskFundingLeg): boolean {
  const swapped = leg.transactions.filter(
    record => record.kind === 'zec-swap' && record.outcome === 'confirmed'
  )
  if (swapped.length === 0) return true
  const lastSwap = swapped.at(-1)!.at
  return (leg.topUps ?? []).some(
    topUp => topUp.outcome === 'arrived' && (topUp.settledAt ?? 0) > lastSwap
  )
}

// Failed swaps into bnbZEC since the last one that went through.
function zecSwapFailures(leg: TaskFundingLeg): number {
  let failures = 0
  for (const record of leg.transactions) {
    if (record.kind !== 'zec-swap') continue
    failures = record.outcome === 'confirmed' ? 0 : failures + 1
  }
  return failures
}

function topUpInFlight(leg: TaskFundingLeg): boolean {
  return (leg.topUps ?? []).some(topUp => topUp.outcome === undefined)
}

/**
 * Why the wallet will not fund a round, in its own words. It names no amount: a site that knows
 * the total it asked for could work out the Shield balance from one.
 */
// The route of a coin Shield holds that is not on the task's chain, such as ZEC on Zcash.
function shieldRoute(asset: TaskFundingAsset) {
  return {
    chainId: parseAssetId(asset.assetId).chainId,
    chainName: asset.chainName,
    assetId: asset.assetId,
    protocolAssetId: asset.protocolAssetId
  }
}

function shieldShortMessage(asset: TaskFundingAsset): string {
  return `Shield does not hold enough ${asset.symbol} for this round`
}

/** Whether Shield holds a round's principal; null when it cannot be read without signing. */
export type ShieldFundingCheck = Readonly<{ enough: boolean }>

export class TaskRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskRefusedError'
  }
}

/**
 * The addresses of a task about to be funded already sent or hold something on chain. A device
 * restored from the recovery phrase counts tasks from 0 again, so its next task can derive the
 * addresses of one made on another device; funding them would mix the two.
 */
export class TaskAddressesUsedError extends Error {
  constructor() {
    super(
      'These addresses are already in use, so no money was moved. Get new addresses to continue.'
    )
    this.name = 'TaskAddressesUsedError'
  }
}

function usedOnChain(accounts: readonly Readonly<{ nonce: number; balance: string }>[]): boolean {
  return accounts.some(account => account.nonce > 0 || account.balance !== '0')
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Task funding step failed'
}

export class TaskFundingLoopService {
  private readonly now: () => number
  private readonly createId: () => string
  private readonly notices = new Map<string, string>()
  // Work swaps that could not go out, per loop. Each was a one-off request, so their reasons
  // outlive the passes that clear notices until the swaps are asked for again.
  private readonly workFailures = new Map<string, string[]>()
  // Each sweep attempt asks the deposit service for a new address, so a leg whose sweep could not
  // be sent waits before asking again.
  private readonly sweepBackoff = new Map<string, { retryAt: number; error?: string }>()
  private readonly ticks = new SerialTaskQueue()
  // Where each BSC token trades, shared by the trades of a batch.
  private readonly venues: TokenVenueCache
  // One trade at a time per task address. Trades on different addresses go out together, and none
  // waits for a pass, which takes seconds with many transactions in flight.
  private readonly legTrades = new Map<string, SerialTaskQueue>()
  // The latest holdings read of each loop, by loop id.
  private readonly holdingsReads = new Map<string, LoopHoldingsRead>()
  // A token's decimals never change, so each token's are read once.
  private readonly tokenDecimals = new Map<string, Promise<number>>()
  // The steps each BSC leg went straight on from since the last pass, by loop and leg. One that
  // comes round again waits for the next pass, so a token that ignores its approval or its sale
  // never has the leg spend its gas in a tight loop.
  private readonly followedSteps = new Map<string, Set<string>>()
  // ZEC task legs that have swapped into bnbZEC and approved every contract they trade it with.
  private readonly zecReady = new Set<string>()
  // Top-ups from Zcash quoted for a window that is still open, by quote id.
  private readonly topUpQuotes = new Map<
    string,
    Readonly<{ loopId: string; legIndex: number; quote: TaskFundingZcashQuote }>
  >()

  constructor(private readonly options: TaskFundingLoopServiceOptions) {
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.venues = createTokenVenueCache(this.now)
  }

  /**
   * Makes a task on addresses nobody used. Another device with the same recovery phrase counts
   * task numbers on its own, so a BSC task number that shows use on chain is passed over, after
   * finding the tasks made from it on. When the chain cannot be read the task is made anyway:
   * funding reads its addresses again and refuses used ones.
   */
  async createTask(
    input: Readonly<{
      scope: TaskPeaScope
      scene: TaskPeaTask['scene']
      legFamilies: readonly ('solana' | 'evm')[]
    }>
  ): Promise<TaskPeaTask> {
    const evm = this.options.evm
    if (!evm || input.legFamilies.some(family => family !== 'evm')) {
      return this.options.tasks.createTask(input)
    }
    let searched = false
    return this.options.tasks.createTask({
      ...input,
      isUsed: async (taskSequence, addresses) => {
        const accounts = await evm.getAccounts(addresses).catch(() => null)
        if (!accounts || !usedOnChain(accounts)) return false
        if (!searched) {
          searched = true
          // A search moves the next task number past every used one; without it they are tried
          // one by one.
          await this.recoverTasks(taskSequence).catch(() => undefined)
        }
        return true
      }
    })
  }

  /**
   * Whether Shield holds a round's principal, read with the session Shield already has: it never
   * signs or opens a window. Null when the balance cannot be read that way.
   */
  async checkShieldFunding(
    scope: TaskPeaScope,
    principal: 'bnb',
    totalRaw: string,
    source?: 'zec'
  ): Promise<ShieldFundingCheck | null> {
    const evm = principal === 'bnb' ? this.options.evm : undefined
    const asset = await (source === 'zec' ? evm?.shieldZecAsset() : evm?.nativeAsset())
    if (!asset) return null
    const balances = await this.options.shield
      .refreshBalances(this.shieldScope(scope), false)
      .catch(() => null)
    if (!balances) return null
    const available = BigInt(
      getConfidentialAvailableForAsset(balances, asset.protocolAssetId) ?? '0'
    )
    return Object.freeze({ enough: available >= BigInt(totalRaw) })
  }

  // ---- Review and approval -------------------------------------------------------------------

  async createReview(input: CreateTaskFundingReviewInput): Promise<TaskFundingLoopView> {
    const context = await this.options.loadContext()
    if (
      typeof input !== 'object' ||
      input === null ||
      typeof input.release !== 'object' ||
      input.release === null ||
      typeof input.totalRaw !== 'string' ||
      (input.gasLamportsPerLeg !== undefined &&
        (typeof input.gasLamportsPerLeg !== 'string' ||
          !/^[1-9][0-9]{0,18}$/.test(input.gasLamportsPerLeg))) ||
      (input.drill !== undefined && typeof input.drill !== 'boolean') ||
      (input.evmPay !== undefined && (input.evmPay !== 'zec' || input.principal !== 'bnb')) ||
      (input.source !== undefined && (input.source !== 'zec' || input.principal !== 'bnb')) ||
      (input.taskSequence !== undefined &&
        (!Number.isSafeInteger(input.taskSequence) || input.taskSequence < 0)) ||
      !Number.isSafeInteger(input.legCount) ||
      input.legCount < 1 ||
      input.legCount > TASK_FUNDING_MAX_LEGS ||
      !Number.isSafeInteger(input.slippageBps) ||
      input.slippageBps < 0 ||
      input.slippageBps > MAX_SLIPPAGE_BPS ||
      (input.release.mode === 'immediate') !== (input.release.windowMs === 0) ||
      !Number.isSafeInteger(input.release.windowMs) ||
      input.release.windowMs < 0 ||
      input.release.windowMs > TASK_FUNDING_MAX_SPREAD_WINDOW_MS
    ) {
      throw new Error('Task funding request is invalid')
    }
    const evm = input.principal === 'bnb' ? this.options.evm : undefined
    if (input.principal === 'bnb' && !evm) {
      throw new TaskRefusedError('BSC task funding is unavailable in this wallet build')
    }
    const refusal = familyRefusal(context, evm ? 'evm' : 'solana')
    if (refusal) throw new TaskRefusedError(refusal)
    const principal = await (input.principal === 'bnb'
      ? evm!.nativeAsset()
      : this.options.resolveAsset(input.principal))
    const gas = !evm && principal?.mint ? await this.options.resolveAsset('sol') : null
    if (!principal || (principal.mint !== null && !gas)) {
      throw new TaskRefusedError(TOKEN_LIST_UNAVAILABLE)
    }
    if ((gas !== null) !== (input.gasLamportsPerLeg !== undefined)) {
      throw new Error('Fee SOL is required exactly when the principal is a token')
    }
    // What leaves Shield for the principal: the principal itself, or Shield ZEC swapped into it.
    const shieldAsset = input.source === 'zec' ? await evm!.shieldZecAsset() : undefined
    if (shieldAsset === null) throw new TaskRefusedError(TOKEN_LIST_UNAVAILABLE)
    const paid = shieldAsset ?? principal
    const principalSplit = splitTaskFundingAmount({
      totalRaw: input.totalRaw,
      count: input.legCount,
      decimals: paid.decimals,
      randomBytes: this.options.randomBytes
    })
    const gasSplit =
      gas && input.gasLamportsPerLeg
        ? splitTaskFundingAmount({
            totalRaw: (BigInt(input.gasLamportsPerLeg) * BigInt(input.legCount)).toString(),
            count: input.legCount,
            decimals: gas.decimals,
            randomBytes: this.options.randomBytes
          })
        : null
    // Shield must be connected before quoting; this also proves the account can sign for it.
    const balances = await this.options.shield.refreshBalances(
      this.shieldScope(context.scope),
      true
    )
    const needs = [
      { asset: paid, amount: BigInt(principalSplit.totalRaw) },
      ...(gas && gasSplit ? [{ asset: gas, amount: BigInt(gasSplit.totalRaw) }] : [])
    ]
    for (const need of needs) {
      const available = getConfidentialAvailableForAsset(balances, need.asset.protocolAssetId)
      const shortfall = need.amount - BigInt(available ?? '0')
      if (shortfall > 0n) {
        throw new TaskRefusedError(shieldShortMessage(need.asset))
      }
    }
    const task =
      input.taskSequence === undefined
        ? await this.createTask({
            scope: context.scope,
            scene: 'generic',
            legFamilies: Array.from({ length: input.legCount }, () =>
              evm ? ('evm' as const) : ('solana' as const)
            )
          })
        : await this.adoptTask(
            context.scope,
            input.taskSequence,
            input.legCount,
            evm ? 'evm' : 'solana'
          )
    const legs = task.legs.map(leg => leg.address)
    if (evm) {
      if (usedOnChain(await evm.getAccounts(legs))) throw new TaskAddressesUsedError()
    }
    const chainId = evm ? evm.chainId : context.solanaChainId
    const reviewed = await Promise.all([
      this.previewDeliveries(
        context,
        chainId,
        paid,
        principal,
        legs,
        principalSplit.amounts,
        input.slippageBps
      ),
      gas && gasSplit
        ? this.previewDeliveries(
            context,
            chainId,
            gas,
            gas,
            legs,
            gasSplit.amounts,
            input.slippageBps
          )
        : Promise.resolve(null)
    ])
    const [principalReview, gasReview] = reviewed
    const now = this.now()
    const reviewExpiresAt = Math.min(
      now + REVIEW_LIFETIME_MS,
      ...principalReview.map(item => item.expiresAt),
      ...(gasReview ?? []).map(item => item.expiresAt)
    )
    const content = {
      scope: context.scope,
      taskSequence: task.taskSequence,
      ...(evm ? { evmChainId: evm.chainId } : { solanaChainId: context.solanaChainId }),
      ...(input.evmPay ? { evmPay: input.evmPay } : {}),
      ...(shieldAsset ? { shieldAsset } : {}),
      principal,
      gas,
      release: Object.freeze({ ...input.release }),
      slippageBps: input.slippageBps,
      ...(input.drill
        ? {
            drill: Object.freeze({
              legIndex: task.legs[Math.floor(this.randomFraction() * task.legs.length)].legIndex
            })
          }
        : {}),
      legs: task.legs.map((leg, index) => ({
        legIndex: leg.legIndex,
        address: leg.address,
        deliveries: [
          { kind: 'principal' as const, ...principalReview[index].delivery },
          ...(gasReview ? [{ kind: 'gas' as const, ...gasReview[index].delivery }] : [])
        ]
      }))
    }
    const loop = createTaskFundingLoop({
      ...content,
      loopId: `task-loop:${this.createId()}`,
      reviewFingerprint: await fingerprintDirectConfidentialApproval(
        taskFundingReviewContent(content)
      ),
      reviewExpiresAt,
      now
    })
    await this.options.store.put(loop)
    return this.view(loop)
  }

  async approve(loopId: string, reviewFingerprint: string): Promise<TaskFundingLoopView> {
    const view = await this.ticks.run(() => this.approveExclusive(loopId, reviewFingerprint))
    void this.tick().catch(() => {})
    return view
  }

  private async approveExclusive(
    loopId: string,
    reviewFingerprint: string
  ): Promise<TaskFundingLoopView> {
    const loop = await this.requireLoop(loopId)
    const context = await this.options.loadContext()
    const refusal = accountRefusal(loop, context)
    if (refusal) throw new Error(refusal)
    if (taskFundingChainId(loop) !== this.chainIdFor(loop, context)) throw new Error(SWITCH_ACCOUNT)
    const fingerprint = await fingerprintDirectConfidentialApproval(taskFundingReviewContent(loop))
    if (fingerprint !== loop.reviewFingerprint || reviewFingerprint !== loop.reviewFingerprint) {
      throw new Error('Task funding review changed; review it again')
    }
    const now = this.now()
    // Spread funding leaves at random times that are never side by side. A leg's deliveries leave
    // together, so a token principal and the SOL for its fees arrive as one funding.
    const spread =
      loop.release.mode === 'spread'
        ? spreadReleaseOffsets(loop.legs.length, loop.release.windowMs, () => this.randomFraction())
        : loop.legs.map(() => 0)
    const offsets = new Map(loop.legs.map((leg, index) => [leg.legIndex, spread[index]!]))
    const approved = await this.options.store.update(loopId, current =>
      approveTaskFundingLoop(current, legIndex => now + (offsets.get(legIndex) ?? 0), now)
    )
    return this.view(approved.zcashQuoteId ? await this.sendZcashFunding(approved) : approved)
  }

  // ---- Funding from Zcash --------------------------------------------------------------------

  private requireZcash(): TaskFundingZcashPort {
    if (!this.options.zcash) {
      throw new TaskRefusedError('Funding a task from Zcash is unavailable in this wallet build')
    }
    return this.options.zcash
  }

  private async zcashDestination(): Promise<
    Readonly<{
      evm: TaskFundingEvmPort
      principal: TaskFundingAsset
      shieldAsset: TaskFundingAsset
    }>
  > {
    const evm = this.options.evm
    if (!evm) throw new TaskRefusedError('BSC task funding is unavailable in this wallet build')
    const principal = await evm.nativeAsset()
    const shieldAsset = await evm.shieldZecAsset()
    if (!principal || !shieldAsset) throw new TaskRefusedError(TOKEN_LIST_UNAVAILABLE)
    return { evm, principal, shieldAsset }
  }

  /**
   * Reviews funding a fresh one-address BSC task from the active account's Zcash funds: 1Click
   * swaps the ZEC into BNB sent straight to the task address. Its return lands in Shield as ZEC.
   */
  async createZcashReview(
    input: Readonly<{ taskSequence: number; amountRaw: string; evmPay?: 'zec' }>
  ): Promise<Readonly<{ view: TaskFundingLoopView; quote: TaskFundingZcashQuote }>> {
    if (
      !Number.isSafeInteger(input.taskSequence) ||
      input.taskSequence < 0 ||
      typeof input.amountRaw !== 'string' ||
      !/^[1-9][0-9]{0,17}$/.test(input.amountRaw) ||
      (input.evmPay !== undefined && input.evmPay !== 'zec')
    ) {
      throw new Error('Task funding request is invalid')
    }
    const context = await this.options.loadContext()
    const refusal = familyRefusal(context, 'evm')
    if (refusal) throw new TaskRefusedError(refusal)
    const { evm, principal, shieldAsset } = await this.zcashDestination()
    const zcash = this.requireZcash()
    const task = await this.adoptTask(context.scope, input.taskSequence, 1, 'evm')
    const leg = task.legs[0]!
    if (usedOnChain(await evm.getAccounts([leg.address]))) throw new TaskAddressesUsedError()
    const quote = await zcash.quote({
      scope: context.scope,
      recipient: leg.address,
      amountRaw: input.amountRaw,
      destination: principal,
      slippageBps: ZCASH_FUNDING_SLIPPAGE_BPS
    })
    if (quote.amountRaw !== input.amountRaw) throw new Error('Zcash funding quote changed')
    const now = this.now()
    const content = {
      scope: context.scope,
      taskSequence: task.taskSequence,
      evmChainId: evm.chainId,
      ...(input.evmPay ? { evmPay: input.evmPay } : {}),
      shieldAsset,
      zcashQuoteId: quote.quoteId,
      principal,
      gas: null,
      release: Object.freeze({ mode: 'immediate' as const, windowMs: 0 }),
      slippageBps: ZCASH_FUNDING_SLIPPAGE_BPS,
      legs: [
        {
          legIndex: leg.legIndex,
          address: leg.address,
          deliveries: [
            {
              kind: 'principal' as const,
              amountRaw: quote.amountRaw,
              expectedOutputRaw: quote.expectedOutputRaw,
              minimumOutputRaw: quote.minimumOutputRaw
            }
          ]
        }
      ]
    }
    const loop = createTaskFundingLoop({
      ...content,
      loopId: `task-loop:${this.createId()}`,
      reviewFingerprint: await fingerprintDirectConfidentialApproval(
        taskFundingReviewContent(content)
      ),
      reviewExpiresAt: Math.min(now + REVIEW_LIFETIME_MS, quote.expiresAt),
      now
    })
    await this.options.store.put(loop)
    return Object.freeze({ view: this.view(loop), quote })
  }

  // Sends an approved loop's ZEC. A send that fails leaves the delivery refunded: nothing left.
  private async sendZcashFunding(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    const legIndex = loop.legs[0]!.legIndex
    const planId = `${TASK_ZCASH_PLAN_PREFIX}${loop.zcashQuoteId}`
    const opened = await this.options.store.update(loop.loopId, current =>
      updateTaskDelivery(
        current,
        legIndex,
        'principal',
        delivery => openTaskDeliveryAttempt(delivery, planId, this.now()),
        this.now()
      )
    )
    try {
      await this.requireZcash().send(loop.scope, loop.zcashQuoteId!)
    } catch (error) {
      await this.settleDelivery(opened, legIndex, 'principal', {
        outcome: 'failed',
        failureStatus: 'NOT_SENT'
      })
      throw error
    }
    return this.options.store.update(loop.loopId, current =>
      updateTaskDelivery(
        current,
        legIndex,
        'principal',
        delivery => markTaskDeliverySubmitted(delivery, this.now()),
        this.now()
      )
    )
  }

  /**
   * Quotes more funding from the active account's Zcash funds for a BSC task address that trades.
   * The quote stays with the wallet until topUp sends it or it expires.
   */
  async quoteTopUp(
    input: Readonly<{ taskSequence: number; legIndex: number; amountRaw: string }>
  ): Promise<Readonly<{ view: TaskFundingLoopView; quote: TaskFundingZcashQuote }>> {
    if (typeof input.amountRaw !== 'string' || !/^[1-9][0-9]{0,17}$/.test(input.amountRaw)) {
      throw new Error('Task funding request is invalid')
    }
    const context = await this.options.loadContext()
    const loop = await this.findTaskLoop(context.scope, input.taskSequence)
    if (!loop || taskFundingFamily(loop) !== 'evm') throw new TaskRefusedError(TASK_NOT_FUNDED)
    const refusal = accountRefusal(loop, context) ?? taskTradeRefusal(loop)
    if (refusal) throw new TaskRefusedError(refusal)
    const leg = loop.legs.find(candidate => candidate.legIndex === input.legIndex)
    if (!leg) throw new Error('The task has no such leg')
    if (leg.unwind.state !== 'idle') {
      throw new TaskRefusedError('This task address is returning to Shield')
    }
    const quote = await this.requireZcash().quote({
      scope: loop.scope,
      recipient: leg.address,
      amountRaw: input.amountRaw,
      destination: loop.principal,
      slippageBps: ZCASH_FUNDING_SLIPPAGE_BPS
    })
    if (quote.amountRaw !== input.amountRaw) throw new Error('Zcash funding quote changed')
    for (const [quoteId, quoted] of this.topUpQuotes) {
      if (quoted.quote.expiresAt <= this.now()) this.topUpQuotes.delete(quoteId)
    }
    this.topUpQuotes.set(quote.quoteId, { loopId: loop.loopId, legIndex: leg.legIndex, quote })
    return Object.freeze({ view: this.view(loop), quote })
  }

  /** Sends a top-up the user approved, quoted by quoteTopUp. */
  async topUp(loopId: string, legIndex: number, quoteId: string): Promise<TaskFundingLoopView> {
    const view = await this.ticks.run(async () => {
      const quoted = this.topUpQuotes.get(quoteId)
      this.topUpQuotes.delete(quoteId)
      if (!quoted || quoted.loopId !== loopId || quoted.legIndex !== legIndex) {
        throw new Error('The top-up quote is unavailable; review it again')
      }
      if (quoted.quote.expiresAt <= this.now()) {
        throw new Error('The top-up quote expired; review it again')
      }
      const loop = await this.requireActiveLoop(loopId, 'funding')
      const refusal = taskTradeRefusal(loop)
      if (refusal) throw new TaskRefusedError(refusal)
      const added = await this.options.store.update(loopId, current =>
        addTaskTopUp(
          current,
          legIndex,
          {
            quoteId,
            amountRaw: quoted.quote.amountRaw,
            expectedOutputRaw: quoted.quote.expectedOutputRaw,
            minimumOutputRaw: quoted.quote.minimumOutputRaw,
            sentAt: this.now()
          },
          this.now()
        )
      )
      try {
        await this.requireZcash().send(loop.scope, quoteId)
      } catch (error) {
        await this.options.store.update(loopId, current =>
          settleTaskTopUp(
            current,
            legIndex,
            quoteId,
            { outcome: 'failed', failureStatus: 'NOT_SENT' },
            this.now()
          )
        )
        throw error
      }
      return this.view(added)
    })
    void this.tick().catch(() => {})
    return view
  }

  // How a swap from Zcash to a task address ended; null while it is still on its way.
  private async zcashOutcome(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    quoteId: string
  ): Promise<TaskDeliverySettlement | null> {
    let status: TaskFundingZcashStatus
    try {
      status = await this.requireZcash().status(loop.scope, quoteId)
    } catch (error) {
      this.notices.set(loop.loopId, errorMessage(error))
      return null
    }
    if (status.state === 'refunded' || status.state === 'failed' || status.state === 'expired') {
      return { outcome: 'failed', failureStatus: status.state.toUpperCase() }
    }
    if (status.state === 'pending') {
      return this.now() > status.expiresAt + ZCASH_FUNDING_STALE_MS
        ? { outcome: 'failed', failureStatus: 'EXPIRED' }
        : null
    }
    if (!status.destinationHash) return null
    const arrival = await this.readEvmArrival(status.destinationHash, leg)
    return arrival
      ? { outcome: 'arrived', transactionHash: status.destinationHash, ...arrival }
      : null
  }

  private async observeTopUps(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    for (const leg of loop.legs) {
      for (const topUp of leg.topUps ?? []) {
        if (topUp.outcome !== undefined) continue
        try {
          const outcome = await this.zcashOutcome(loop, leg, topUp.quoteId)
          if (!outcome) continue
          loop = await this.options.store.update(loop.loopId, current =>
            settleTaskTopUp(current, leg.legIndex, topUp.quoteId, outcome, this.now())
          )
        } catch (error) {
          this.notices.set(loop.loopId, errorMessage(error))
        }
      }
    }
    return loop
  }

  /**
   * Withdraws these BSC task addresses' trading coin to Shield while they keep the tokens they
   * bought and the gas to sell them; each trades on once its deposit settles, and may be topped
   * up again. Its task stays as it is.
   */
  async withdraw(loopId: string, legIndexes: readonly number[]): Promise<TaskFundingLoopView> {
    const view = await this.ticks.run(async () => {
      const loop = await this.requireActiveLoop(loopId, 'funding')
      if (taskFundingFamily(loop) !== 'evm') throw new Error('Only a BSC task withdraws')
      if (loop.endRequestedAt !== undefined) {
        throw new TaskRefusedError('This task is returning to Shield')
      }
      if (legIndexes.length === 0) throw new Error('Name the task addresses to withdraw from')
      for (const legIndex of legIndexes) {
        const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
        if (!leg) throw new Error('Task funding leg does not exist')
        if (leg.unwind.state !== 'idle') {
          throw new TaskRefusedError(`Task address ${legIndex + 1} is already returning to Shield`)
        }
        if (
          leg.pending ||
          topUpInFlight(leg) ||
          leg.deliveries.some(
            delivery => delivery.state === 'planned' || delivery.state === 'submitted'
          )
        ) {
          throw new TaskRefusedError(
            `Task address ${legIndex + 1} still has funding or a transaction in flight; try again shortly`
          )
        }
      }
      const now = this.now()
      return this.view(
        await this.options.store.update(loopId, current =>
          startTaskFundingUnwind(
            current,
            now,
            this.unwindSchedule(current, now, legIndexes),
            legIndexes,
            true
          )
        )
      )
    })
    void this.tick().catch(() => {})
    return view
  }

  /**
   * The BSC task address a trade without one goes to: a sale goes to the one holding the most of
   * the token, a buy to the one holding the most of what buys spend.
   */
  async pickTradeLeg(taskSequence: number, side: 'buy' | 'sell', token: string): Promise<number> {
    const loop = await this.findTaskLoop((await this.options.loadContext()).scope, taskSequence)
    if (!loop) throw new EvmTradeRefusedError(TASK_NOT_FUNDED)
    if (taskFundingFamily(loop) !== 'evm') throw new Error('Name the task address to trade on')
    const early = taskTradeRefusal(loop)
    if (early) throw new EvmTradeRefusedError(early)
    const legs = loop.legs.filter(leg => legTradeRefusal(leg) === null)
    if (legs.length === 0) {
      throw new EvmTradeRefusedError(
        (loop.legs.length === 1 ? legTradeRefusal(loop.legs[0]!) : null) ??
          'No task address can trade now'
      )
    }
    if (legs.length === 1 && side === 'buy') return legs[0]!.legIndex
    const evm = this.requireEvm()
    const read =
      side === 'sell' ? normalizeEvmToken(token) : loop.evmPay === 'zec' ? FOUR_MEME_BSC.zec : null
    const balances = await Promise.all(
      legs.map(async leg =>
        read === null
          ? BigInt(await evm.getBalance(leg.address))
          : readEvmTokenBalance(evm, read, leg.address)
      )
    )
    let best = 0
    balances.forEach((balance, index) => {
      if (balance > balances[best]!) best = index
    })
    if (side === 'sell' && balances[best]! < EVM_TOKEN_DUST) {
      throw new EvmTradeRefusedError('No task address holds this token')
    }
    return legs[best]!.legIndex
  }

  discard(loopId: string): Promise<void> {
    return this.ticks.run(async () => {
      const loop = await this.requireLoop(loopId)
      if (loop.stage !== 'review') throw new Error('Only an unapproved review can be discarded')
      await this.options.store.delete(loopId)
    })
  }

  // ---- Work swap and unwind ------------------------------------------------------------------

  /**
   * Swaps part of each leg's principal, the stand-in for a task's own work. The swaps go out one at
   * a time in random order, each a random gap after the last one landed; a leg still being funded
   * swaps once its funding arrives.
   */
  async startWork(loopId: string, shareBps: number): Promise<TaskFundingLoopView> {
    if (
      !Number.isSafeInteger(shareBps) ||
      shareBps < TASK_WORK_SHARE_MIN_BPS ||
      shareBps > TASK_WORK_SHARE_MAX_BPS
    ) {
      throw new Error('Swap share is invalid')
    }
    const view = await this.ticks.run(async () => {
      const loop = await this.requireActiveLoop(loopId, 'funding')
      if (taskFundingFamily(loop) === 'evm') throw new Error('BSC tasks have no work swap yet')
      if (!(await this.workCounter(loop))) throw new Error('Swap asset is unavailable')
      this.workFailures.delete(loopId)
      return this.view(
        await this.options.store.update(loopId, current =>
          requestTaskWork(current, shareBps, this.now())
        )
      )
    })
    void this.tick().catch(() => {})
    return view
  }

  /**
   * Ends the task and returns its money to Shield: funding still in Shield is cancelled and
   * requested swaps are dropped. The return starts now if nothing is in flight, else on the pass
   * after it lands. Of `sellTokens`, a BSC task's addresses also sell back those they hold.
   */
  async endTask(loopId: string, sellTokens: readonly string[] = []): Promise<TaskFundingLoopView> {
    const loop = await this.requireLoop(loopId)
    const held = await this.heldTokens(
      loop,
      loop.legs.filter(leg => leg.unwind.state !== 'retired').map(leg => leg.legIndex),
      sellTokens
    )
    const view = await this.ticks.run(async () => {
      await this.requireActiveLoop(loopId, 'funding')
      this.workFailures.delete(loopId)
      const ending = await this.options.store.update(loopId, current =>
        requestTaskFundingEnd(nameTaskHeldTokens(current, held, this.now()), this.now())
      )
      return this.view(await this.startReturnIfReady(ending))
    })
    void this.tick().catch(() => {})
    return view
  }

  /**
   * Which of `tokens` each of these BSC task addresses holds at least dust of, read with balanceOf
   * through the task RPC. The chain cannot list an address's tokens, so the user names them.
   */
  async heldTokens(
    loop: TaskFundingLoop,
    legIndexes: readonly number[],
    tokens: readonly string[]
  ): Promise<ReadonlyMap<number, readonly string[]>> {
    if (tokens.length === 0) return new Map()
    if (taskFundingFamily(loop) !== 'evm') {
      throw new Error('Only a BSC task sells named tokens back')
    }
    const evm = this.requireEvm()
    const named = tokens.map(normalizeEvmToken)
    const read = await Promise.all(
      loop.legs
        .filter(leg => legIndexes.includes(leg.legIndex))
        .map(async leg => {
          const balances = await Promise.all(
            named.map(token => readEvmTokenBalance(evm, token, leg.address))
          )
          return [
            leg.legIndex,
            named.filter((_, index) => balances[index]! >= EVM_TOKEN_DUST)
          ] as const
        })
    )
    return new Map(read.filter(([, held]) => held.length > 0))
  }

  /**
   * Continues a paused task. Its planned funding leaves at new times from now, spread over the
   * approved window as at approval, and requested swaps may go; the gaps between task addresses
   * still apply.
   */
  async continueTask(loopId: string): Promise<TaskFundingLoopView> {
    const view = await this.ticks.run(async () => {
      const loop = await this.requireActiveLoop(loopId, 'funding')
      if (!loop.pause) throw new Error('This task is not paused')
      const now = this.now()
      const planned = loop.legs.filter(leg =>
        leg.deliveries.some(delivery => delivery.state === 'planned')
      )
      const spread =
        loop.release.mode === 'spread'
          ? spreadReleaseOffsets(planned.length, loop.release.windowMs, () => this.randomFraction())
          : planned.map(() => 0)
      const offsets = new Map(planned.map((leg, index) => [leg.legIndex, spread[index]!]))
      return this.view(
        await this.options.store.update(loopId, current =>
          resumeTaskFunding(current, legIndex => now + (offsets.get(legIndex) ?? 0), now)
        )
      )
    })
    void this.tick().catch(() => {})
    return view
  }

  /**
   * Starts an ending task's return once none of its addresses still to return has funding or a
   * transaction in flight. Funding that fell back to planned since the end is cancelled first.
   */
  private async startReturnIfReady(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    if (loop.stage !== 'funding' || loop.endRequestedAt === undefined) return loop
    const ending = await this.options.store.update(loop.loopId, current =>
      requestTaskFundingEnd(current, this.now())
    )
    const remaining = ending.legs.filter(leg => leg.unwind.state === 'idle')
    if (
      remaining.some(
        leg =>
          leg.pending ||
          topUpInFlight(leg) ||
          leg.deliveries.some(delivery => delivery.state === 'submitted')
      )
    ) {
      return ending
    }
    return this.startReturn(
      ending,
      remaining.map(leg => leg.legIndex)
    )
  }

  /**
   * Starts these task addresses' return to Shield, a random gap apart. Their task legs move to
   * sweeping, and those that were never funded retire straight away.
   */
  private async startReturn(
    loop: TaskFundingLoop,
    legIndexes: readonly number[]
  ): Promise<TaskFundingLoop> {
    const now = this.now()
    const started = await this.options.store.update(loop.loopId, current =>
      startTaskFundingUnwind(
        current,
        now,
        this.unwindSchedule(current, now, legIndexes),
        legIndexes
      )
    )
    await this.options.tasks
      .retireLegs(loop.scope, loop.taskSequence, legIndexes, leg =>
        this.isLegEmpty(started, leg.address)
      )
      .catch(error => this.notices.set(loop.loopId, errorMessage(error)))
    return started
  }

  /**
   * Returns these task addresses to Shield while the others keep trading, and tries again the
   * return of any whose return stopped. One already returning is left as it is; one with funding
   * or a transaction in flight cannot start yet.
   */
  async returnLegs(
    loopId: string,
    legIndexes: readonly number[],
    sellTokens: readonly string[] = []
  ): Promise<TaskFundingLoopView> {
    const held = await this.heldTokens(await this.requireLoop(loopId), legIndexes, sellTokens)
    const view = await this.ticks.run(async () => {
      const loop = await this.requireLoop(loopId)
      const refusal = accountRefusal(loop, await this.options.loadContext())
      if (refusal) throw new Error(refusal)
      if (loop.stage !== 'funding' && loop.stage !== 'unwinding') {
        throw new Error('Task funding loop is not live')
      }
      const legs = legIndexes.map(legIndex => {
        const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
        if (!leg) throw new Error('Task funding leg does not exist')
        return leg
      })
      const retrying = legs.filter(leg => leg.unwind.state === 'blocked')
      for (const leg of retrying) this.sweepBackoff.delete(`${loopId}:${leg.legIndex}`)
      let current =
        retrying.length === 0 && held.size === 0
          ? loop
          : await this.options.store.update(loopId, latest =>
              retrying.reduce(
                (next, leg) => transitionTaskUnwind(next, leg.legIndex, 'active', this.now()),
                nameTaskHeldTokens(latest, held, this.now())
              )
            )
      const starting = legs.filter(leg => leg.unwind.state === 'idle')
      if (starting.length > 0) {
        current = await this.startReturn(
          current,
          starting.map(leg => leg.legIndex)
        )
      }
      return this.view(current)
    })
    void this.tick().catch(() => {})
    return view
  }

  /**
   * Swaps on one funded leg of a live loop. Unlike the single work swap it may repeat, but only
   * while the loop is funding and the leg has nothing else in flight; the transaction passes the
   * same leg checks as every other swap before the leg key signs it.
   */
  async trade(input: TaskFundingTradeInput): Promise<TaskFundingTradeResult> {
    if (
      !Number.isSafeInteger(input.slippageBps) ||
      input.slippageBps < 1 ||
      input.slippageBps > MAX_SLIPPAGE_BPS ||
      typeof input.amountIn !== 'string' ||
      // Up to uint256: BSC token amounts carry 18 decimals. Solana checks its own u64 below.
      !/^[1-9][0-9]{0,77}$/.test(input.amountIn) ||
      BigInt(input.amountIn) >= 2n ** 256n ||
      (input.inputMint === null) === (input.outputMint === null)
    ) {
      throw new Error('Trade request is invalid')
    }
    // Why the wallet will not trade now reaches the page in these words.
    const found = await this.findTaskLoop(
      (await this.options.loadContext()).scope,
      input.taskSequence
    )
    if (!found) throw new EvmTradeRefusedError(TASK_NOT_FUNDED)
    const early = taskTradeRefusal(found)
    if (early) throw new EvmTradeRefusedError(early)
    const result = await this.onLeg(found.loopId, input.legIndex, async () => {
      // Checked again once it is this trade's turn on the leg. Recording the transaction checks the
      // leg and the stage once more, atomically, before it is sent: a second trade on the leg, or
      // a return started meanwhile, stops it there.
      const loop = await this.requireLoop(found.loopId)
      const leg = loop.legs.find(candidate => candidate.legIndex === input.legIndex)
      const refusal =
        accountRefusal(loop, await this.options.loadContext()) ??
        taskTradeRefusal(loop) ??
        (leg ? legTradeRefusal(leg) : null)
      if (refusal) throw new EvmTradeRefusedError(refusal)
      if (!leg) throw new Error('The task has no such leg')
      const task = await this.requireTask(loop)
      if (taskFundingFamily(loop) === 'evm') return this.sendEvmTrade(loop, task, leg, input)
      if (BigInt(input.amountIn) >= 2n ** 64n) throw new Error('Trade request is invalid')
      const sent = await this.sendSwap(
        loop,
        task,
        leg,
        'trade',
        input.inputMint,
        input.outputMint,
        input.amountIn,
        input.slippageBps
      )
      const pending = sent.loop.legs.find(candidate => candidate.legIndex === leg.legIndex)?.pending
      if (!pending) throw new Error('Trade was not recorded')
      return Object.freeze({
        signature: pending.signature,
        outAmount: sent.quote.outAmount,
        minAmountOut: sent.quote.minAmountOut,
        router: sent.quote.router
      })
    })
    this.watchPending(found.loopId, input.legIndex, result.signature)
    return result
  }

  private onLeg<T>(loopId: string, legIndex: number, operation: () => Promise<T>): Promise<T> {
    const key = `${loopId}:${legIndex}`
    let queue = this.legTrades.get(key)
    if (!queue) {
      queue = new SerialTaskQueue()
      this.legTrades.set(key, queue)
    }
    return queue.run(operation)
  }

  /**
   * Looks for a sent transaction each second until it lands; a pass covers it after that.
   * `onConfirmed` runs when this watch, and not a pass, saw it go through.
   */
  private watchPending(
    loopId: string,
    legIndex: number,
    signature: string,
    onConfirmed?: () => Promise<void>
  ): void {
    const wait = this.options.wait
    if (!wait) return
    void (async () => {
      for (let look = 1; look * PENDING_WATCH_INTERVAL_MS <= PENDING_WATCH_MS; look += 1) {
        await wait(PENDING_WATCH_INTERVAL_MS)
        const loop = await this.options.store.get(loopId)
        const leg = loop?.legs.find(candidate => candidate.legIndex === legIndex)
        const pending = leg?.pending
        if (!loop || !leg || pending?.signature !== signature) return
        const after = await this.observePending(loop, leg, pending, {
          expire: false,
          resend: look % PENDING_WATCH_RESEND_LOOKS === 0
        }).catch(() => loop)
        const seen = after.legs.find(candidate => candidate.legIndex === legIndex)
        if (seen?.pending?.signature === signature) continue
        const landed = seen?.transactions.find(record => record.signature === signature)
        if (landed?.outcome === 'confirmed') await onConfirmed?.()
        return
      }
    })().catch(() => {})
  }

  /**
   * Watches a transaction the loop sent for a BSC leg by itself, and takes the leg's next step as
   * soon as it goes through. One that failed, or that the watch lost, is left to the next pass.
   */
  private followLeg(loop: TaskFundingLoop, legIndex: number, step: string): void {
    const wait = this.options.wait
    const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
    const pending = leg?.pending
    if (!wait || !leg || !pending) return
    const { loopId } = loop
    this.watchPending(loopId, legIndex, pending.signature, async () => {
      const key = `${loopId}:${legIndex}`
      const followed = this.followedSteps.get(key) ?? new Set<string>()
      if (followed.has(step)) return
      this.followedSteps.set(key, followed.add(step))
      for (let look = 1; look <= LANDED_NONCE_LOOKS; look += 1) {
        const nonce = await this.requireEvm()
          .getNonce(leg.address, 'latest')
          .catch(() => 0)
        if (nonce > (pending.nonce ?? Number.MAX_SAFE_INTEGER)) {
          return this.advanceLandedLeg(loopId, legIndex)
        }
        await wait(PENDING_WATCH_INTERVAL_MS)
      }
    })
  }

  /** What a pass would do next for one BSC leg, under the same conditions and never beside one. */
  private advanceLandedLeg(loopId: string, legIndex: number): Promise<void> {
    return this.ticks.run(async () => {
      let loop = await this.requireLoop(loopId)
      if (loop.stage !== 'funding' && loop.stage !== 'unwinding') return
      if (accountRefusal(loop, await this.options.loadContext())) return
      try {
        if (loop.stage === 'funding') {
          loop = await this.pauseIfLate(loop, await this.options.readPauseAfterMs())
          if (!loop.pause && loop.endRequestedAt === undefined) {
            loop = await this.advanceZecSetup(loop, legIndex)
          }
        }
        const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
        if (leg && leg.unwind.state !== 'idle') {
          await this.advanceReturningLeg(loop, await this.requireTask(loop), legIndex)
        }
      } catch (error) {
        this.notices.set(loopId, errorMessage(error))
      }
    })
  }

  /**
   * An account's loop for each of its tasks that was ever reviewed, by task sequence: the approved
   * one, or else the latest review. Loops are not secret, so this reads them while the wallet is
   * locked.
   */
  async taskLoops(scope: TaskPeaScope): Promise<ReadonlyMap<number, TaskFundingLoop>> {
    const loops = new Map<number, TaskFundingLoop>()
    for (const loop of await this.options.store.list()) {
      if (!sameScope(loop.scope, scope)) continue
      const kept = loops.get(loop.taskSequence)
      if (!kept || kept.stage === 'review') loops.set(loop.taskSequence, loop)
    }
    return loops
  }

  /** An account's loop for a task, as taskLoops picks it. */
  async findTaskLoop(scope: TaskPeaScope, taskSequence: number): Promise<TaskFundingLoop | null> {
    return (await this.taskLoops(scope)).get(taskSequence) ?? null
  }

  async viewTaskLoop(
    scope: TaskPeaScope,
    taskSequence: number
  ): Promise<TaskFundingLoopView | null> {
    const loop = await this.findTaskLoop(scope, taskSequence)
    return loop ? this.view(loop) : null
  }

  // A task funds once: its legs must all be fresh Solana legs and no approved loop may use it.
  private async adoptTask(
    scope: TaskPeaScope,
    taskSequence: number,
    legCount: number,
    family: 'solana' | 'evm'
  ): Promise<TaskPeaTask> {
    const task = (await this.options.tasks.listTasks(scope)).find(
      candidate => candidate.taskSequence === taskSequence
    )
    if (!task) throw new Error('The task does not exist for the active account')
    if (
      task.legs.length !== legCount ||
      task.legs.some(leg => leg.family !== family || leg.state !== 'active')
    ) {
      throw new Error(
        `Only a task whose legs are all active ${family === 'evm' ? 'BSC' : 'Solana'} addresses can be funded`
      )
    }
    const loops = (await this.options.store.list()).filter(
      loop => sameScope(loop.scope, scope) && loop.taskSequence === taskSequence
    )
    if (loops.some(loop => loop.stage !== 'review')) {
      throw new Error('This task was already funded')
    }
    // An earlier review nobody approved is replaced by this one.
    for (const loop of loops) await this.options.store.delete(loop.loopId)
    return task
  }

  // ---- Recovery ------------------------------------------------------------------------------

  /**
   * Finds this account's BSC tasks on chain from its recovery phrase, as a restored device must:
   * from `fromSequence`, each task number's addresses are derived and read through the task RPC,
   * until 20 task numbers in a row show nothing. A task still holding BNB is stored with a loop
   * paused until the user continues it or returns it to Shield, and the next task number moves
   * past every task number in use. A read that fails stores nothing.
   */
  async recoverTasks(fromSequence: number): Promise<TaskRecoveryResult> {
    if (!Number.isSafeInteger(fromSequence) || fromSequence < 0 || fromSequence > MAX_BIP32_INDEX) {
      throw new Error('Task recovery request is invalid')
    }
    const context = await this.options.loadContext()
    const refusal = familyRefusal(context, 'evm')
    if (refusal) throw new TaskRefusedError(refusal)
    const evm = this.requireEvm()
    const principal = await evm.nativeAsset()
    if (!principal) throw new TaskRefusedError(TOKEN_LIST_UNAVAILABLE)
    const { scope } = context
    // This device knows what the tasks it funded hold.
    const known = new Set(
      [...(await this.taskLoops(scope)).values()]
        .filter(loop => loop.stage !== 'review')
        .map(loop => loop.taskSequence)
    )
    const scan = await scanEvmTaskSequences({
      fromSequence,
      known,
      sweepFeeWei: EVM_NATIVE_TRANSFER_GAS * BigInt(await evm.getGasPrice()),
      derive: sequences => this.options.tasks.deriveEvmLegs(scope, sequences, TASK_RECOVERY_LEGS),
      readAccounts: addresses => evm.getAccounts(addresses)
    })
    return this.ticks.run(async () => {
      const restored = await this.options.tasks.restoreTasks(
        scope,
        scan.holding,
        (scan.highestUsed ?? -1) + 1
      )
      await this.loopRecoveredTasks(scope, evm.chainId, principal)
      if (fromSequence === 0) await this.options.tasks.markSearched(scope)
      return Object.freeze({
        scannedFrom: fromSequence,
        scannedThrough: scan.scannedThrough,
        found: Object.freeze(restored.tasks.map(task => task.taskSequence)),
        nextSequence: restored.nextSequence
      })
    })
  }

  /**
   * Gives each task found on chain that has no loop yet its loop, paused. A search that stopped
   * between storing a task and its loop leaves the task to the next one.
   */
  private async loopRecoveredTasks(
    scope: TaskPeaScope,
    evmChainId: string,
    principal: TaskFundingAsset
  ): Promise<void> {
    const loops = await this.taskLoops(scope)
    for (const task of await this.options.tasks.listTasks(scope)) {
      const loop = loops.get(task.taskSequence)
      if (task.recoveredAt === undefined || (loop && loop.stage !== 'review')) continue
      const legs = task.legs.map(leg => ({ legIndex: leg.legIndex, address: leg.address }))
      await this.options.store.put(
        createRecoveredTaskFundingLoop({
          loopId: `task-loop:${this.createId()}`,
          scope,
          taskSequence: task.taskSequence,
          evmChainId,
          principal,
          slippageBps: RECOVERED_SLIPPAGE_BPS,
          reviewFingerprint: await fingerprintDirectConfidentialApproval({
            scope,
            taskSequence: task.taskSequence,
            evmChainId,
            legs
          }),
          legs,
          now: this.now()
        })
      )
    }
  }

  // ---- Reads ---------------------------------------------------------------------------------

  async list(): Promise<readonly TaskFundingLoopView[]> {
    const context = await this.options.loadContext()
    return Object.freeze(
      (await this.options.store.list())
        .filter(loop => sameScope(loop.scope, context.scope))
        .map(loop => this.view(loop))
    )
  }

  async get(loopId: string): Promise<TaskFundingLoopView> {
    return this.view(await this.requireLoop(loopId))
  }

  /**
   * Where this account's Shield-funded money is: every live task with what each task address holds
   * on chain now, plus tasks closed in the last week with what went back to Shield.
   */
  async wallets(): Promise<TaskWalletsOverview> {
    const context = await this.options.loadContext()
    const accountKey = taskPeaAccountKey(context.scope)
    const now = this.now()
    const loops = (await this.options.store.list()).filter(
      loop => sameScope(loop.scope, context.scope) && isTaskWalletsLoop(loop, now)
    )
    if (loops.length === 0) {
      return Object.freeze({ accountKey, solUsdPrice: null, tasks: Object.freeze([]) })
    }
    const tasks = await this.options.tasks.listTasks(context.scope)
    const holdings = await Promise.all(
      loops.map(
        async loop =>
          new Map(
            await Promise.all(
              loop.legs.map(
                async leg =>
                  [
                    leg.legIndex,
                    shouldReadTaskLeg(loop, leg)
                      ? await this.readLegHoldings(loop, leg.address)
                      : null
                  ] as const
              )
            )
          )
      )
    )
    // Only Solana tasks are priced through Jupiter. A BSC task's token contracts never leave the
    // wallet for a price, so those tokens show no USD value.
    const solana = loops.flatMap((loop, index) =>
      taskFundingFamily(loop) === 'evm' ? [] : [holdings[index]!]
    )
    let tokenInfo: ReadonlyMap<string, TaskTokenInfo> = new Map()
    if (solana.length > 0 && this.options.tokenInfo) {
      const mints = solana.flatMap(map =>
        [...map.values()].flatMap(item => item?.tokens.map(token => token.mint) ?? [])
      )
      try {
        tokenInfo = await this.options.tokenInfo([WRAPPED_SOL_MINT, ...mints])
      } catch {
        // Prices are a convenience; the holdings themselves come from the chain.
      }
    }
    return Object.freeze({
      accountKey,
      solUsdPrice: tokenInfo.get(WRAPPED_SOL_MINT)?.usdPrice ?? null,
      tasks: Object.freeze(
        loops.map((loop, index) =>
          buildTaskWalletTask({
            loop,
            task: tasks.find(task => task.taskSequence === loop.taskSequence),
            holdings: holdings[index]!,
            tokenInfo,
            now,
            ...(this.notices.get(loop.loopId) ? { notice: this.notices.get(loop.loopId) } : {})
          })
        )
      )
    })
  }

  /**
   * What a funded leg holds now, read from chain; null when the read failed. A loop's legs are read
   * together, and that read answers every call for the loop while it runs and for about a second
   * after, unless the wallet records a change to the legs meanwhile.
   */
  async legHoldings(loop: TaskFundingLoop, address: string): Promise<TaskLegHoldings | null> {
    return (await this.loopHoldings(loop)).get(address) ?? null
  }

  private loopHoldings(
    loop: TaskFundingLoop
  ): Promise<ReadonlyMap<string, TaskLegHoldings | null>> {
    const key = JSON.stringify(loop.legs)
    const last = this.holdingsReads.get(loop.loopId)
    if (
      last?.key === key &&
      (last.settledAt === undefined || this.now() - last.settledAt < HOLDINGS_REUSE_MS)
    ) {
      return last.read
    }
    const entry: LoopHoldingsRead = {
      key,
      read: Promise.all(
        loop.legs.map(
          async leg => [leg.address, await this.readLegHoldings(loop, leg.address)] as const
        )
      ).then(legs => new Map(legs))
    }
    // A leg that could not be read is null, so the read always settles.
    void entry.read.then(() => {
      entry.settledAt = this.now()
    })
    this.holdingsReads.set(loop.loopId, entry)
    return entry.read
  }

  private readTokenDecimals(evm: TaskFundingEvmPort, token: string): Promise<number> {
    const known = this.tokenDecimals.get(token)
    if (known) return known
    const read = readEvmTokenDecimals(evm, token)
    this.tokenDecimals.set(token, read)
    // A failed read is not kept, so the next one asks again.
    read.catch(() => {
      if (this.tokenDecimals.get(token) === read) this.tokenDecimals.delete(token)
    })
    return read
  }

  private async readLegHoldings(
    loop: TaskFundingLoop,
    address: string
  ): Promise<TaskLegHoldings | null> {
    try {
      if (taskFundingFamily(loop) === 'evm') {
        const evm = this.requireEvm()
        const held = loop.legs.find(leg => leg.address === address)?.heldTokens ?? []
        const [lamports, tokens, usdt] = await Promise.all([
          evm.getBalance(address),
          Promise.all(
            held.map(async mint => {
              const [amount, decimals] = await Promise.all([
                readEvmTokenBalance(evm, mint, address),
                this.readTokenDecimals(evm, mint)
              ])
              return { mint, amountRaw: amount.toString(), decimals }
            })
          ),
          readEvmTokenBalance(evm, FOUR_MEME_BSC.usdt, address)
        ])
        // A ZEC task's bnbZEC, and USDT four.meme refunded from a buy, are swapped back on return,
        // so they are listed with the rest.
        const zec =
          loop.evmPay === 'zec' ? await readEvmTokenBalance(evm, FOUR_MEME_BSC.zec, address) : 0n
        return {
          lamports,
          tokens: [
            ...tokens,
            ...(usdt >= EVM_USDT_RESIDUE_MIN
              ? [{ mint: FOUR_MEME_BSC.usdt, amountRaw: usdt.toString(), decimals: 18 }]
              : []),
            ...(zec >= EVM_ZEC_RESIDUE_MIN
              ? [{ mint: FOUR_MEME_BSC.zec, amountRaw: zec.toString(), decimals: 18 }]
              : [])
          ]
        }
      }
      const [lamports, accounts] = await Promise.all([
        this.options.chain.getBalance(address),
        this.options.chain.getTokenAccounts(address)
      ])
      return {
        lamports,
        tokens: accounts
          .filter(account => !account.isNative)
          .map(account => ({
            mint: account.mint,
            amountRaw: account.amountRaw,
            decimals: account.decimals
          }))
      }
    } catch {
      return null
    }
  }

  // ---- Progress ------------------------------------------------------------------------------

  /** Advances every live loop once; alarms, startup and the open page all call it. */
  tick(): Promise<void> {
    return this.ticks.run(async () => {
      const loops = (await this.options.store.list()).filter(
        loop => loop.stage === 'funding' || loop.stage === 'unwinding'
      )
      if (loops.length === 0) return
      const pauseAfterMs = await this.options.readPauseAfterMs()
      let context: TaskFundingContext | null = null
      try {
        context = await this.options.loadContext()
      } catch (error) {
        for (const loop of loops) this.notices.set(loop.loopId, errorMessage(error))
      }
      for (const loop of loops) {
        const refusal = context ? accountRefusal(loop, context) : null
        if (!context || refusal) {
          if (refusal) this.notices.set(loop.loopId, refusal)
          // Nothing runs while the wallet is locked or another account is active, but steps still
          // run late.
          await this.pauseIfLate(loop, pauseAfterMs).catch(() => {})
          continue
        }
        // Problems found during this pass stay visible until the next pass.
        this.notices.delete(loop.loopId)
        try {
          await this.advance(loop.loopId, pauseAfterMs)
        } catch (error) {
          this.notices.set(loop.loopId, errorMessage(error))
        }
      }
      const current = await this.options.store.list()
      const live = current.filter(loop => loop.stage === 'funding' || loop.stage === 'unwinding')
      if (live.length > 0) {
        const now = this.now()
        const releases = live
          .flatMap(loop => loop.legs.flatMap(leg => leg.deliveries))
          .filter(delivery => delivery.state === 'planned' && delivery.releaseAt > now)
          .map(delivery => delivery.releaseAt)
        const unwindStarts = live
          .flatMap(loop => loop.legs)
          .filter(leg => leg.unwind.state === 'active' && (leg.unwindAfter ?? 0) > now)
          .map(leg => leg.unwindAfter!)
        const workStarts = live
          .flatMap(loop => loop.legs)
          .filter(leg => leg.work !== undefined && leg.work.after > now)
          .map(leg => leg.work!.after)
        const nextRelease = Math.min(
          now + OBSERVE_INTERVAL_MS,
          ...releases,
          ...unwindStarts,
          ...workStarts
        )
        await this.options.scheduleTick(nextRelease)
      }
    })
  }

  /**
   * Pauses a funding loop whose next step is due the threshold or more ago. A paused loop sends
   * nothing new until the user continues it or ends it.
   */
  private async pauseIfLate(loop: TaskFundingLoop, pauseAfterMs: number): Promise<TaskFundingLoop> {
    const now = this.now()
    if (pauseLateTaskFunding(loop, now, pauseAfterMs) === loop) return loop
    return this.options.store.update(loop.loopId, current =>
      pauseLateTaskFunding(current, now, pauseAfterMs)
    )
  }

  private async advance(loopId: string, pauseAfterMs: number): Promise<void> {
    let loop = await this.requireLoop(loopId)
    for (const leg of loop.legs) this.followedSteps.delete(`${loopId}:${leg.legIndex}`)
    if (loop.stage === 'funding') {
      loop = await this.pauseIfLate(loop, pauseAfterMs)
      // A paused or ending loop still sees what is in flight land, but starts nothing new.
      const holding = loop.pause !== undefined || loop.endRequestedAt !== undefined
      if (!holding) loop = await this.releaseDueDeliveries(loop)
      loop = await this.observeDeliveries(loop)
      loop = await this.observeTopUps(loop)
      loop = await this.observeLegTransactions(loop)
      if (!holding) loop = await this.advanceWork(loop)
      if (!holding) loop = await this.advanceZecSetup(loop)
      loop = await this.startReturnIfReady(loop)
    } else if (loop.stage === 'unwinding') {
      loop = await this.observeLegTransactions(loop)
    } else {
      return
    }
    if (loop.legs.some(leg => leg.unwind.state !== 'idle')) loop = await this.advanceUnwind(loop)
    if (loop.stage === 'unwinding' && loop.legs.every(leg => leg.unwind.state === 'retired')) {
      await this.options.store.update(loopId, current => closeTaskFundingLoop(current, this.now()))
    }
  }

  // ---- Funding (B5, B6) ----------------------------------------------------------------------

  private withdrawInput(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    delivery: TaskDelivery,
    asset: TaskFundingAsset
  ): PrepareConfidentialFundingInput {
    const route = {
      chainId: taskFundingChainId(loop),
      chainName: asset.chainName,
      assetId: asset.assetId,
      protocolAssetId: asset.protocolAssetId
    }
    const paid = delivery.kind === 'principal' ? loop.shieldAsset : undefined
    const source = paid ? shieldRoute(paid) : route
    return {
      network: loop.scope.network,
      keyDomainId: loop.scope.keyDomainId,
      accountId: loop.scope.accountId,
      operation: 'withdraw',
      sourceDomain: 'shield',
      destinationDomain: 'public',
      source: { ...source, amountRaw: delivery.amountRaw },
      destination: route,
      slippageBps: loop.slippageBps,
      externalRecipient: leg.address,
      // One key per attempt: a restart re-prepares the same Shield plan instead of a second one.
      dedupKey: `${loop.loopId}:${leg.legIndex}:${delivery.kind}:${delivery.attempts.length}`
    }
  }

  private assetFor(loop: TaskFundingLoop, kind: TaskDeliveryKind): TaskFundingAsset {
    const asset = kind === 'principal' ? loop.principal : loop.gas
    if (!asset) throw new Error('Task delivery asset is missing')
    return asset
  }

  private async releaseDueDeliveries(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    // Funding from Zcash goes out when the user approves it, never from Shield.
    if (loop.zcashQuoteId !== undefined) return loop
    const now = this.now()
    const confirmations: {
      legIndex: number
      kind: TaskDeliveryKind
      planId: string
      fingerprint: string
    }[] = []
    const plannedAt = (leg: TaskFundingLeg) =>
      leg.deliveries.reduce(
        (earliest, delivery) =>
          delivery.state === 'planned' ? Math.min(earliest, delivery.releaseAt) : earliest,
        Number.MAX_SAFE_INTEGER
      )
    // Legs due together go in the order they were planned for, which is random.
    for (const leg of [...loop.legs].sort((left, right) => plannedAt(left) - plannedAt(right))) {
      const due = leg.deliveries.filter(
        delivery => delivery.state === 'planned' && delivery.releaseAt <= now
      )
      if (due.length === 0) continue
      // Spread funding also waits for the other legs' funding to land, so a slow delivery, or a
      // locked wallet or sleeping computer holding several back, never lands them side by side.
      if (loop.release.mode === 'spread') {
        const waiting = await this.waitForFundingGap(loop, leg)
        if (waiting) {
          loop = waiting
          continue
        }
      }
      for (const delivery of due) {
        let review: ConfidentialFundingReview
        try {
          review = await this.options.shield.prepare(
            this.withdrawInput(loop, leg, delivery, this.assetFor(loop, delivery.kind))
          )
        } catch (error) {
          // Nothing was signed; the delivery stays planned and the next tick tries again.
          this.notices.set(loop.loopId, errorMessage(error))
          continue
        }
        loop = await this.options.store.update(loop.loopId, current =>
          updateTaskDelivery(
            current,
            leg.legIndex,
            delivery.kind,
            item => openTaskDeliveryAttempt(item, review.planId, this.now()),
            this.now()
          )
        )
        const bound = this.matchesDelivery(
          {
            amountRaw: review.sourceAmountRaw,
            recipient: review.destinationAddress,
            externalRecipient: review.externalRecipient,
            minimumOutputRaw: review.minimumOutputRaw
          },
          leg,
          delivery
        )
        if (!bound) {
          // An unsigned plan that drifted is abandoned; one already signed is only observed.
          if (review.phase === 'prepared') {
            loop = await this.abandonUnsigned(loop, leg, delivery, review.planId, 'QUOTE_CHANGED')
          }
          continue
        }
        // The drilled delivery stays unsigned until observation abandons it.
        if (review.phase === 'prepared' && !this.isDrillHold(loop, leg.legIndex, delivery)) {
          confirmations.push({
            legIndex: leg.legIndex,
            kind: delivery.kind,
            planId: review.planId,
            fingerprint: review.payloadFingerprint
          })
        }
      }
    }
    // Deliveries of one release go out together; each is its own Shield withdrawal.
    await Promise.allSettled(
      confirmations.map(item =>
        this.confirmDelivery(loop.loopId, item.legIndex, item.kind, item.planId, item.fingerprint)
      )
    )
    return this.requireLoop(loop.loopId)
  }

  private async confirmDelivery(
    loopId: string,
    legIndex: number,
    kind: TaskDeliveryKind,
    planId: string,
    fingerprint: string
  ): Promise<void> {
    await this.options.shield.confirm(planId, fingerprint)
    await this.options.store.update(loopId, current => {
      const delivery = current.legs
        .find(leg => leg.legIndex === legIndex)
        ?.deliveries.find(item => item.kind === kind)
      const attempt = delivery?.attempts.at(-1)
      return delivery?.state === 'submitted' &&
        attempt?.fundingPlanId === planId &&
        attempt.submittedAt === undefined
        ? updateTaskDelivery(
            current,
            legIndex,
            kind,
            item => markTaskDeliverySubmitted(item, this.now()),
            this.now()
          )
        : current
    })
  }

  private settleDelivery(
    loop: TaskFundingLoop,
    legIndex: number,
    kind: TaskDeliveryKind,
    settlement: Parameters<typeof settleTaskDeliveryAttempt>[1]
  ): Promise<TaskFundingLoop> {
    return this.options.store.update(loop.loopId, current =>
      updateTaskDelivery(
        current,
        legIndex,
        kind,
        delivery =>
          settleTaskDeliveryAttempt(
            settlement.outcome === 'arrived' && delivery.attempts.at(-1)?.submittedAt === undefined
              ? markTaskDeliverySubmitted(delivery, delivery.attempts.at(-1)!.preparedAt)
              : delivery,
            settlement,
            this.now()
          ),
        this.now()
      )
    )
  }

  private async observeDeliveries(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    for (const leg of loop.legs) {
      for (const delivery of leg.deliveries) {
        const attempt = delivery.attempts.at(-1)
        if (delivery.state !== 'submitted' || !attempt) continue
        if (isZcashAttempt(attempt)) {
          const outcome = await this.zcashOutcome(
            loop,
            leg,
            attempt.fundingPlanId.slice(TASK_ZCASH_PLAN_PREFIX.length)
          )
          if (outcome) loop = await this.settleDelivery(loop, leg.legIndex, delivery.kind, outcome)
          continue
        }
        let plan: ConfidentialFundingPlan
        try {
          plan = await this.options.shield.getPlan(attempt.fundingPlanId)
        } catch (error) {
          // Shield only ever deletes plans that were never signed: expired or cancelled ones.
          if (errorMessage(error) === SHIELD_PLAN_NOT_FOUND) {
            loop = await this.settleDelivery(loop, leg.legIndex, delivery.kind, {
              outcome: 'failed',
              failureStatus: 'DISCARDED_UNSIGNED'
            })
          } else {
            this.notices.set(loop.loopId, errorMessage(error))
          }
          continue
        }
        const phase = plan.phase
        if (phase === 'prepared') {
          // Funding Shield prepared is not confirmed once the task paused or is ending; nothing has
          // left Shield, and Continue releases it again.
          const holding = loop.pause ? 'PAUSED' : loop.endRequestedAt !== undefined ? 'ENDED' : null
          if (holding) {
            loop = await this.abandonUnsigned(loop, leg, delivery, plan.planId, holding)
            continue
          }
          if (this.isDrillHold(loop, leg.legIndex, delivery)) {
            if (this.now() - attempt.preparedAt < DRILL_HOLD_MS) continue
            loop = await this.abandonUnsigned(loop, leg, delivery, plan.planId, 'DRILL_TIMEOUT')
            continue
          }
          const bound = this.matchesDelivery(
            {
              amountRaw: plan.source.amountRaw,
              recipient: plan.destination.address,
              externalRecipient: plan.externalRecipient,
              minimumOutputRaw: plan.minimumOutputRaw
            },
            leg,
            delivery
          )
          if (!bound || plan.approvalExpiresAt <= this.now()) {
            loop = await this.abandonUnsigned(
              loop,
              leg,
              delivery,
              plan.planId,
              bound ? 'EXPIRED_UNSIGNED' : 'QUOTE_CHANGED'
            )
          } else {
            await this.confirmDelivery(
              loop.loopId,
              leg.legIndex,
              delivery.kind,
              plan.planId,
              plan.approvalFingerprint
            ).catch(error => this.notices.set(loop.loopId, errorMessage(error)))
          }
          continue
        }
        if (phase === 'ready') {
          loop = await this.observeArrival(loop, leg, delivery, plan)
          continue
        }
        if (['refunded', 'failed', 'expired', 'cancelled', 'partial'].includes(phase)) {
          loop = await this.settleDelivery(loop, leg.legIndex, delivery.kind, {
            outcome: 'failed',
            failureStatus: (plan.errorStatus ?? phase.toUpperCase()).slice(0, 64)
          })
          continue
        }
        if (phase === 'needs-auth') {
          this.notices.set(loop.loopId, 'Reconnect Shield to continue funding')
        }
        if (attempt.submittedAt === undefined && phase !== 'authorized') {
          loop = await this.options.store.update(loop.loopId, current =>
            updateTaskDelivery(
              current,
              leg.legIndex,
              delivery.kind,
              item => markTaskDeliverySubmitted(item, this.now()),
              this.now()
            )
          )
        }
      }
    }
    return loop
  }

  /** A delivery arrives only once the leg's own chain history shows the funds. */
  private async observeArrival(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    delivery: TaskDelivery,
    plan: ConfidentialFundingPlan
  ): Promise<TaskFundingLoop> {
    const signature = plan.withdraws[0]?.transactionHash
    if (!signature) return loop
    if (taskFundingFamily(loop) === 'evm') {
      const arrival = await this.readEvmArrival(signature, leg)
      return arrival
        ? this.settleDelivery(loop, leg.legIndex, delivery.kind, {
            outcome: 'arrived',
            transactionHash: signature,
            ...arrival
          })
        : loop
    }
    const summary = await this.options.chain.getTransactionSummary(signature, leg.address)
    if (!summary || summary.failed) return loop
    const asset = this.assetFor(loop, delivery.kind)
    const received =
      asset.mint === null
        ? summary.nativeDeltaRaw
        : summary.tokenDeltas.find(delta => delta.mint === asset.mint)?.amountRaw
    if (!received || !/^[1-9][0-9]*$/.test(received)) return loop
    return this.settleDelivery(loop, leg.legIndex, delivery.kind, {
      outcome: 'arrived',
      transactionHash: signature,
      receivedRaw: received,
      arrivedAt: summary.blockTime === null ? this.now() : summary.blockTime * 1_000
    })
  }

  // ---- Leg transactions ----------------------------------------------------------------------

  private async requireTask(loop: TaskFundingLoop): Promise<TaskPeaTask> {
    const task = (await this.options.tasks.listTasks(loop.scope)).find(
      candidate => candidate.taskSequence === loop.taskSequence
    )
    if (!task) throw new Error('Task addresses are unavailable')
    return task
  }

  private legAppId(loop: TaskFundingLoop, task: TaskPeaTask, leg: TaskFundingLeg): string {
    const taskLeg = task.legs[leg.legIndex]
    if (!taskLeg || taskLeg.family !== taskFundingFamily(loop) || taskLeg.address !== leg.address) {
      throw new Error('Task leg does not match its address')
    }
    return taskLeg.appId
  }

  /**
   * Signs and records the transaction before broadcasting it, so a restart finds the signature and
   * waits for it instead of building a second transaction from the same balance.
   */
  private async sendLegTransaction(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    kind: TaskTransactionKind,
    transaction: string,
    lastValidBlockHeight: number,
    feeLamports: string,
    expectation: TaskLegTransactionExpectation,
    extra: Pick<TaskPendingTransaction, 'amountRaw' | 'mint' | 'depositId'> = {}
  ): Promise<TaskFundingLoop> {
    const signed = await this.options.signer.sign({
      scope: loop.scope,
      appId: this.legAppId(loop, task, leg),
      chainId: taskFundingChainId(loop),
      transaction,
      check: summary => assertTaskLegTransaction(summary, expectation)
    })
    const pending: TaskPendingTransaction = {
      kind,
      signature: signed.signature,
      signedTransaction: signed.signedTransaction,
      lastValidBlockHeight,
      sentAt: this.now(),
      feeLamports,
      ...extra
    }
    const next = await this.options.store.update(loop.loopId, current =>
      recordTaskPendingTransaction(current, leg.legIndex, pending, this.now())
    )
    await this.options.chain.broadcast(signed.signedTransaction).catch(() => {})
    return next
  }

  private async sendSwap(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    kind: 'work-swap' | 'swap-back' | 'trade',
    inputMint: string | null,
    outputMint: string | null,
    amountIn: string,
    slippageBps: number = loop.slippageBps
  ): Promise<{ loop: TaskFundingLoop; quote: TaskFundingSwapQuote }> {
    const quote = await this.options.swap.quote({
      sender: leg.address,
      inputMint,
      outputMint,
      amountIn,
      slippageBps
    })
    const transaction = await this.options.swap.buildTransaction(quote.quoteHandle)
    const { lastValidBlockHeight } = await this.options.chain.getLatestBlockhash()
    const next = await this.sendLegTransaction(
      loop,
      task,
      leg,
      kind,
      transaction,
      // The swap service chose the blockhash; one fresh validity window bounds its wait.
      lastValidBlockHeight,
      '5000',
      {
        kind: 'swap',
        leg: leg.address,
        ownTokenAccounts: this.options.chain.ownTokenAccounts(leg.address)
      },
      { amountRaw: amountIn, ...(inputMint ? { mint: inputMint } : {}) }
    )
    return { loop: next, quote }
  }

  private async observeLegTransactions(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    for (const leg of loop.legs) {
      const pending = leg.pending
      if (!pending) continue
      loop = await this.observePending(loop, leg, pending, { expire: true, resend: true })
    }
    return loop
  }

  /**
   * Records a leg's in-flight transaction once it lands. A pass may also send it again or let it
   * expire; a watch right after sending only looks, and now and then sends it again.
   */
  private async observePending(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    pending: TaskPendingTransaction,
    check: PendingCheck
  ): Promise<TaskFundingLoop> {
    if (taskFundingFamily(loop) === 'evm') return this.observeEvmPending(loop, leg, pending, check)
    const status = await this.options.chain.getSignatureStatus(pending.signature)
    let outcome: 'confirmed' | 'failed' | 'expired' | null = null
    if (status.status === 'confirmed' || status.status === 'finalized') outcome = 'confirmed'
    else if (status.status === 'failed') outcome = 'failed'
    else if (
      // A lagging RPC node can hand out a nearly spent blockhash and miss a transaction that
      // landed, so a transaction expires only after a full validity window has surely passed
      // and the chain still has no record of it.
      check.expire &&
      this.now() - pending.sentAt >= PENDING_EXPIRY_GRACE_MS &&
      (await this.options.chain.getBlockHeight()) > (pending.lastValidBlockHeight ?? 0)
    ) {
      const landed = await this.options.chain.getTransactionSummary(pending.signature, leg.address)
      outcome = landed ? (landed.failed ? 'failed' : 'confirmed') : 'expired'
    } else if (status.status === 'unknown' && check.resend) {
      // Resending the same signed bytes cannot spend twice.
      await this.options.chain.broadcast(pending.signedTransaction).catch(() => {})
    }
    if (!outcome) return loop
    const summary =
      outcome === 'expired'
        ? null
        : await this.options.chain.getTransactionSummary(pending.signature, leg.address)
    if (outcome !== 'expired' && !summary) return loop
    return this.resolvePending(loop.loopId, leg.legIndex, {
      kind: pending.kind,
      signature: pending.signature,
      outcome,
      feeLamports: summary ? summary.feeRaw : '0',
      ...(summary ? { nativeDeltaRaw: summary.nativeDeltaRaw } : {}),
      at: this.now()
    })
  }

  // A watch and a pass can both see a transaction land: the first to record it settles it.
  private resolvePending(
    loopId: string,
    legIndex: number,
    record: TaskTransactionRecord
  ): Promise<TaskFundingLoop> {
    return this.options.store.update(loopId, current => {
      const pending = current.legs.find(leg => leg.legIndex === legIndex)?.pending
      if (pending?.signature !== record.signature) return current
      return resolveTaskPendingTransaction(current, legIndex, record, this.now())
    })
  }

  // A SOL principal swaps into USDC, and a token principal into SOL.
  private workCounter(loop: TaskFundingLoop): Promise<TaskFundingAsset | null> {
    return this.options.resolveAsset(loop.principal.mint === null ? 'usdc' : 'sol')
  }

  /**
   * Sends requested work swaps one at a time, in random order: a leg swaps once its funding has
   * arrived, no other leg's swap is in flight, and the last one landed a random gap ago. A swap that
   * cannot go out is dropped with its reason, to be asked for again.
   */
  private async advanceWork(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    if (!loop.legs.some(leg => leg.work)) return loop
    const drop = (legIndex: number) =>
      this.options.store.update(loop.loopId, current =>
        cancelTaskWork(current, legIndex, this.now())
      )
    let task: TaskPeaTask | null = null
    for (const legIndex of this.shuffled(loop.legs.map(leg => leg.legIndex))) {
      const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)!
      const work = leg.work
      if (!work || leg.pending || work.after > this.now()) continue
      const principal = leg.deliveries.find(delivery => delivery.kind === 'principal')
      // Funding that stayed in Shield left nothing to swap.
      if (principal?.state === 'refunded') {
        loop = await drop(legIndex)
        continue
      }
      const received = principal?.attempts.find(
        attempt => attempt.outcome === 'arrived'
      )?.receivedRaw
      if (!received) continue
      const waiting = await this.waitForGap(
        loop,
        taskStepOpensAt(loop, legIndex, 'swap'),
        (current, until, now) => deferTaskWork(current, legIndex, until, now)
      )
      if (waiting) {
        loop = waiting
        continue
      }
      const amountIn = (BigInt(received) * BigInt(work.shareBps)) / 10_000n
      if (amountIn > 0n) {
        try {
          const counter = await this.workCounter(loop)
          if (!counter) throw new Error('Swap asset is unavailable')
          task ??= await this.requireTask(loop)
          loop = (
            await this.sendSwap(
              loop,
              task,
              leg,
              'work-swap',
              loop.principal.mint,
              counter.mint,
              amountIn.toString()
            )
          ).loop
          continue
        } catch (error) {
          this.workFailures.set(loop.loopId, [
            ...(this.workFailures.get(loop.loopId) ?? []),
            `Leg #${legIndex}: ${errorMessage(error)}`
          ])
        }
      }
      // A swap that could not go out is not tried again by itself, and a share too small to swap
      // has nothing to swap.
      loop = await drop(legIndex)
    }
    return loop
  }

  /**
   * Gets a ZEC task's legs, or only the one given, ready to trade once their funding arrives, one
   * transaction per leg at a time: each swaps its BNB, all but the gas it keeps, into bnbZEC, then
   * approves the contracts it trades bnbZEC with. The next goes out once the last one lands. A swap
   * that fails is tried again on a later pass, a limited number of times.
   */
  private async advanceZecSetup(loop: TaskFundingLoop, onlyLeg?: number): Promise<TaskFundingLoop> {
    if (loop.evmPay !== 'zec') return loop
    const evm = this.requireEvm()
    let task: TaskPeaTask | null = null
    for (const leg of loop.legs) {
      if (onlyLeg !== undefined && leg.legIndex !== onlyLeg) continue
      const key = `${loop.loopId}:${leg.legIndex}`
      const swapNeeded = zecSwapNeeded(leg)
      if (leg.pending || leg.unwind.state !== 'idle' || (this.zecReady.has(key) && !swapNeeded)) {
        continue
      }
      if (legTradeRefusal(leg)) continue
      try {
        task ??= await this.requireTask(loop)
        if (swapNeeded) {
          const failures = zecSwapFailures(leg)
          if (failures >= MAX_ZEC_SWAP_FAILURES) {
            this.notices.set(
              loop.loopId,
              `Task address ${leg.legIndex + 1} could not swap its BNB into ZEC`
            )
            continue
          }
          loop = await this.sendZecSwap(loop, task, leg)
          this.followLeg(loop, leg.legIndex, 'zec-swap')
          continue
        }
        const allowances = await Promise.all(
          EVM_ZEC_SPENDERS.map(spender =>
            readEvmTokenAllowance(evm, FOUR_MEME_BSC.zec, leg.address, spender)
          )
        )
        const spender = EVM_ZEC_SPENDERS.find((_, index) => allowances[index]! < ALLOWANCE_SET)
        if (!spender) {
          this.zecReady.add(key)
          continue
        }
        loop = await this.sendEvmLegTransaction(
          loop,
          task,
          leg,
          'approve',
          planEvmApprove(FOUR_MEME_BSC.zec, spender),
          { mint: FOUR_MEME_BSC.zec },
          0n,
          this.readLegForSend(leg),
          'trade'
        )
        this.followLeg(loop, leg.legIndex, `approve:${spender}`)
      } catch (error) {
        this.notices.set(
          loop.loopId,
          `Task address ${leg.legIndex + 1} could not get ready to trade in ZEC: ${errorMessage(error)}`
        )
      }
    }
    return loop
  }

  private async sendZecSwap(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg
  ): Promise<TaskFundingLoop> {
    const reads = this.readLegForSend(leg)
    const [gasPrice, balance] = await Promise.all([reads.gasPrice, reads.balance])
    const price = gasPrice > ZEC_KEEP_GAS_PRICE_MIN ? gasPrice : ZEC_KEEP_GAS_PRICE_MIN
    const amountIn = balance - (ZEC_LEG_KEEP_GAS + ZEC_SWAP_GAS) * price
    if (amountIn <= 0n) {
      throw new EvmTradeRefusedError('It holds too little BNB to keep gas and swap the rest')
    }
    const plan = await planEvmZecPurchase(this.requireEvm(), {
      leg: leg.address,
      amountIn: amountIn.toString(),
      slippageBps: loop.slippageBps,
      nowMs: this.now()
    })
    return this.sendEvmLegTransaction(
      loop,
      task,
      leg,
      'zec-swap',
      plan,
      { amountRaw: plan.amountIn },
      ZEC_LEG_KEEP_GAS,
      reads
    )
  }

  // ---- Unwind (B7) ---------------------------------------------------------------------------

  private async isLegEmpty(loop: TaskFundingLoop, address: string): Promise<boolean> {
    if (taskFundingFamily(loop) === 'evm') {
      const evm = this.requireEvm()
      if ((await evm.getBalance(address)) !== '0') return false
      const held = loop.legs.find(leg => leg.address === address)?.heldTokens ?? []
      for (const token of held) {
        if ((await readEvmTokenBalance(evm, token, address)) >= EVM_TOKEN_DUST) return false
      }
      return (
        (await readEvmTokenBalance(evm, FOUR_MEME_BSC.usdt, address)) < EVM_USDT_RESIDUE_MIN &&
        (await readEvmTokenBalance(evm, FOUR_MEME_BSC.zec, address)) < EVM_ZEC_RESIDUE_MIN
      )
    }
    const [lamports, accounts] = await Promise.all([
      this.options.chain.getBalance(address),
      this.options.chain.getTokenAccounts(address)
    ])
    return lamports === '0' && accounts.length === 0
  }

  private async advanceUnwind(loop: TaskFundingLoop): Promise<TaskFundingLoop> {
    const task = await this.requireTask(loop)
    for (const leg of loop.legs) {
      try {
        loop = await this.advanceReturningLeg(loop, task, leg.legIndex)
      } catch (error) {
        this.notices.set(loop.loopId, errorMessage(error))
      }
    }
    return loop
  }

  // A withdrawal ends as soon as nothing of it is left to wait for.
  private async advanceReturningLeg(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    legIndex: number
  ): Promise<TaskFundingLoop> {
    const next = await this.advanceLeg(loop, task, legIndex)
    const unwind = next.legs.find(leg => leg.legIndex === legIndex)?.unwind
    return unwind?.state === 'swept' && unwind.keep ? this.advanceLeg(next, task, legIndex) : next
  }

  private async advanceLeg(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    legIndex: number
  ): Promise<TaskFundingLoop> {
    const leg = loop.legs.find(candidate => candidate.legIndex === legIndex)
    if (!leg || leg.pending) return loop
    const update = (change: (current: TaskFundingLoop) => TaskFundingLoop) =>
      this.options.store.update(loop.loopId, change)

    if (leg.unwind.state === 'depositing') {
      const deposit = leg.unwind.deposits.at(-1)!
      const record = await this.options.shield.refreshExternalDeposit(deposit.depositId, false)
      if (record.phase === 'ready' && record.settledOutputRaw) {
        return update(current =>
          settleTaskSweepDeposit(
            current,
            legIndex,
            {
              depositId: deposit.depositId,
              outcome: 'settled',
              settledOutputRaw: record.settledOutputRaw
            },
            this.now()
          )
        )
      }
      if (record.phase === 'refunded' || record.phase === 'failed') {
        return update(current =>
          settleTaskSweepDeposit(
            current,
            legIndex,
            {
              depositId: deposit.depositId,
              outcome: record.phase === 'refunded' ? 'refunded' : 'failed'
            },
            this.now()
          )
        )
      }
      return loop
    }

    // A withdrawal is done once its deposit settled: the leg trades on with what it kept.
    if (leg.unwind.state === 'swept' && leg.unwind.keep) {
      return update(current => finishTaskWithdrawal(current, legIndex, this.now()))
    }
    if (leg.unwind.state === 'swept') {
      const retired = await this.options.tasks.retireLegs(
        loop.scope,
        loop.taskSequence,
        [legIndex],
        taskLeg => this.isLegEmpty(loop, taskLeg.address)
      )
      return update(current =>
        transitionTaskUnwind(
          current,
          legIndex,
          retired.legs[legIndex]?.state === 'retired' ? 'retired' : 'active',
          this.now()
        )
      )
    }

    if (leg.unwind.state !== 'active') return loop
    if (leg.unwindAfter !== undefined && leg.unwindAfter > this.now()) return loop
    if (taskFundingFamily(loop) === 'evm') return this.advanceEvmLeg(loop, task, leg)
    const [lamports, tokenAccounts] = await Promise.all([
      this.options.chain.getBalance(leg.address),
      this.options.chain.getTokenAccounts(leg.address)
    ])
    const sweepFee = solanaSweepFee()
    const action = planTaskUnwindAction({ lamports, tokenAccounts, sweepFeeLamports: sweepFee })
    switch (action.kind) {
      case 'blocked':
        return update(current =>
          transitionTaskUnwind(current, legIndex, 'blocked', this.now(), action.reason)
        )
      case 'empty': {
        const last = leg.unwind.deposits.at(-1)
        // A refunded sweep is still on its way back to the leg; retiring now would strand it.
        if (last && last.outcome !== 'settled') return loop
        return update(current => transitionTaskUnwind(current, legIndex, 'swept', this.now()))
      }
      case 'swap-back': {
        try {
          return (
            await this.sendSwap(
              loop,
              task,
              leg,
              'swap-back',
              action.account.mint,
              null,
              action.account.amountRaw
            )
          ).loop
        } catch (error) {
          this.notices.set(loop.loopId, errorMessage(error))
          return update(current =>
            transitionTaskUnwind(current, legIndex, 'blocked', this.now(), 'unswappable-token')
          )
        }
      }
      case 'close': {
        const { blockhash, lastValidBlockHeight } = await this.options.chain.getLatestBlockhash()
        const built = buildSolanaCloseAccountsTransaction({
          owner: leg.address,
          accounts: action.accounts,
          recentBlockhash: blockhash
        })
        return this.sendLegTransaction(
          loop,
          task,
          leg,
          'close',
          built.transactionBase64,
          lastValidBlockHeight,
          built.feeLamports,
          {
            kind: 'close',
            leg: leg.address,
            accounts: action.accounts.map(account => account.address)
          }
        )
      }
      case 'sweep': {
        const backoffKey = `${loop.loopId}:${legIndex}`
        const backoff = this.sweepBackoff.get(backoffKey)
        if (backoff && backoff.retryAt > this.now()) {
          // Each pass clears notices; keep the failed sweep's reason on screen until it retries.
          if (backoff.error) this.notices.set(loop.loopId, backoff.error)
          return loop
        }
        const waiting = await this.waitForReturnGap(loop, leg, 'send')
        if (waiting) return waiting
        const retryAt = this.now() + SWEEP_RETRY_BACKOFF_MS
        this.sweepBackoff.set(backoffKey, { retryAt })
        try {
          return await this.sendSweep(loop, task, leg, legIndex, sweepFee, action.lamports)
        } catch (error) {
          const minutes = Math.ceil(SWEEP_RETRY_BACKOFF_MS / 60_000)
          this.sweepBackoff.set(backoffKey, {
            retryAt,
            error: `Return to Shield failed for task address ${legIndex + 1}: ${errorMessage(error)}. Retrying within ${minutes} minutes.`
          })
          throw error
        }
      }
    }
  }

  private async sendSweep(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    legIndex: number,
    sweepFee: string,
    lamports: string
  ): Promise<TaskFundingLoop> {
    const update = (change: (current: TaskFundingLoop) => TaskFundingLoop) =>
      this.options.store.update(loop.loopId, change)
    const sol = await this.options.resolveAsset('sol')
    if (!sol) throw new Error('SOL is unavailable for the sweep')
    const deposit = await this.options.shield.createExternalDeposit({
      network: loop.scope.network,
      keyDomainId: loop.scope.keyDomainId,
      accountId: loop.scope.accountId,
      source: {
        chainId: taskFundingChainId(loop),
        chainName: sol.chainName,
        assetId: sol.assetId,
        protocolAssetId: sol.protocolAssetId,
        // The deposit service has no any-amount address for SOL; the leg sends exactly this.
        amountRaw: lamports
      },
      refundAddress: leg.address
    })
    const minimum = deposit.quote.quote.minAmountIn ?? deposit.amountRaw
    if (BigInt(lamports) < BigInt(minimum)) {
      return update(current =>
        transitionTaskUnwind(current, legIndex, 'blocked', this.now(), 'dust')
      )
    }
    const { blockhash, lastValidBlockHeight } = await this.options.chain.getLatestBlockhash()
    const built = buildSolanaSweepTransaction({
      sender: leg.address,
      recipient: deposit.depositAddress,
      lamports,
      recentBlockhash: blockhash
    })
    if (built.feeLamports !== sweepFee) throw new Error('Sweep fee changed while building')
    const sent = await this.sendLegTransaction(
      loop,
      task,
      leg,
      'sweep',
      built.transactionBase64,
      lastValidBlockHeight,
      built.feeLamports,
      {
        kind: 'sweep',
        leg: leg.address,
        recipient: deposit.depositAddress,
        lamports,
        feeLamports: built.feeLamports
      },
      { amountRaw: lamports, depositId: deposit.depositId }
    )
    this.sweepBackoff.delete(`${loop.loopId}:${legIndex}`)
    return sent
  }

  // ---- EVM legs ------------------------------------------------------------------------------

  private requireEvm(): TaskFundingEvmPort {
    if (!this.options.evm) throw new Error('BSC task funding is unavailable')
    return this.options.evm
  }

  private chainIdFor(loop: TaskFundingLoop, context: TaskFundingContext): string {
    return taskFundingFamily(loop) === 'evm' ? this.requireEvm().chainId : context.solanaChainId
  }

  /**
   * A Shield payout to an EVM leg is often an internal transfer, which the receipt does not show,
   * so what arrived is the leg's balance change across the payout's block.
   */
  private async readEvmArrival(
    hash: string,
    leg: TaskFundingLeg
  ): Promise<{ receivedRaw: string; arrivedAt: number } | null> {
    const evm = this.requireEvm()
    const receipt = await evm.getReceipt(hash)
    if (!receipt || receipt.status !== 'success') return null
    const arrivedAt = await evm.getBlockTimestamp(receipt.blockNumber)
    let received: bigint
    try {
      const [after, before] = await Promise.all([
        evm.getBalance(leg.address, receipt.blockNumber),
        evm.getBalance(leg.address, receipt.blockNumber - 1)
      ])
      received = BigInt(after) - BigInt(before)
    } catch (error) {
      // Nodes forget old balances. A leg that has done nothing since holds exactly what arrived.
      const quiet =
        leg.transactions.length === 0 &&
        !leg.pending &&
        leg.deliveries.every(delivery => delivery.state !== 'arrived')
      if (!quiet) throw error
      received = BigInt(await evm.getBalance(leg.address))
    }
    return received > 0n ? { receivedRaw: received.toString(), arrivedAt } : null
  }

  /**
   * An EVM transaction settles once its receipt appears. Without one it is sent again from the
   * same signed bytes, which cannot spend twice, and a pass may let it expire.
   */
  private async observeEvmPending(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    pending: TaskPendingTransaction,
    check: PendingCheck
  ): Promise<TaskFundingLoop> {
    const evm = this.requireEvm()
    let receipt = await evm.getReceipt(pending.signature)
    if (!receipt && check.expire && this.now() - pending.sentAt >= PENDING_EXPIRY_GRACE_MS) {
      if (!(await this.evmPendingCannotLand(leg, pending))) return loop
      // One that landed while the chain was read used its own nonce, and its receipt shows it.
      receipt = await evm.getReceipt(pending.signature)
      if (!receipt) {
        return this.resolvePending(loop.loopId, leg.legIndex, {
          kind: pending.kind,
          signature: pending.signature,
          outcome: 'expired',
          feeLamports: '0',
          at: this.now()
        })
      }
    } else if (!receipt) {
      if (check.resend) await evm.broadcast(pending.signedTransaction).catch(() => {})
      return loop
    }
    let nativeDeltaRaw: string | undefined
    try {
      const [after, before] = await Promise.all([
        evm.getBalance(leg.address, receipt.blockNumber),
        evm.getBalance(leg.address, receipt.blockNumber - 1)
      ])
      nativeDeltaRaw = (BigInt(after) - BigInt(before)).toString()
    } catch {
      // The change is a detail of the record; the outcome alone settles the transaction.
    }
    return this.resolvePending(loop.loopId, leg.legIndex, {
      kind: pending.kind,
      signature: pending.signature,
      outcome: receipt.status === 'success' ? 'confirmed' : 'failed',
      feeLamports: receipt.feeRaw,
      ...(nativeDeltaRaw !== undefined ? { nativeDeltaRaw } : {}),
      at: this.now()
    })
  }

  /**
   * Whether an EVM transaction that has no receipt two minutes after it was sent can no longer
   * land. Only two cases qualify:
   * - Another transaction used its nonce. Only this leg's key signs for the leg, so that nonce is
   *   spent for good.
   * - Its nonce is still free, and every node refuses it when it is sent again now. A node that
   *   holds a transaction answers that it already knows it, so none holds this one, and nothing
   *   brings it into a block once the wallet stops sending it.
   * A transaction that a node holds, or that a node may hold because it did not answer, might
   * still land with its nonce, so it stays in flight.
   */
  private async evmPendingCannotLand(
    leg: TaskFundingLeg,
    pending: TaskPendingTransaction
  ): Promise<boolean> {
    const evm = this.requireEvm()
    if ((await evm.getNonce(leg.address, 'latest')) > (pending.nonce ?? Number.MAX_SAFE_INTEGER)) {
      return true
    }
    return evm.broadcast(pending.signedTransaction).then(
      () => false,
      (error: unknown) => error instanceof EvmTransactionRejectedError
    )
  }

  /**
   * An EVM leg returns its tokens to BNB first, one transaction at a time, then sweeps its whole
   * BNB balance to Shield. Each goes out once the last one lands.
   */
  private async advanceEvmLeg(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg
  ): Promise<TaskFundingLoop> {
    const update = (change: (current: TaskFundingLoop) => TaskFundingLoop) =>
      this.options.store.update(loop.loopId, change)
    const evm = this.requireEvm()
    // Tokens are sold first, one transaction at a time; dust the curve cannot sell stays. USDT a
    // USDT-priced buy was refunded follows them, and then bnbZEC, which tokens priced in ZEC sell
    // for; a residue too small to be worth a swap stays.
    // A withdrawal keeps the tokens the leg bought, and the gas to sell them later.
    const keep = leg.unwind.keep === true
    const sales: readonly (readonly [string, bigint])[] = [
      ...(keep ? [] : (leg.heldTokens ?? []).map(token => [token, EVM_TOKEN_DUST] as const)),
      [FOUR_MEME_BSC.usdt, EVM_USDT_RESIDUE_MIN],
      [FOUR_MEME_BSC.zec, EVM_ZEC_RESIDUE_MIN]
    ]
    for (const [token, minimum] of sales) {
      const amount = await readEvmTokenBalance(evm, token, leg.address)
      if (amount < minimum) continue
      // Trades on chain need no gap, so a sale goes out while other addresses trade; only the
      // sweep below waits for the others'.
      try {
        const sent = await this.sendEvmSale(loop, task, leg, 'swap-back', token, amount.toString())
        const step = sent.result.approval ? 'approve' : 'swap-back'
        this.followLeg(sent.loop, leg.legIndex, `${step}:${token}`)
        return sent.loop
      } catch (error) {
        this.notices.set(loop.loopId, errorMessage(error))
        return update(current =>
          transitionTaskUnwind(current, leg.legIndex, 'blocked', this.now(), 'unswappable-token')
        )
      }
    }
    const balance = BigInt(await evm.getBalance(leg.address))
    if (balance === 0n) {
      const last = leg.unwind.deposits.at(-1)
      // A refunded sweep is still on its way back to the leg; retiring now would strand it.
      if (last && last.outcome !== 'settled') return loop
      return update(current => transitionTaskUnwind(current, leg.legIndex, 'swept', this.now()))
    }
    const gasPrice = BigInt(await evm.getGasPrice())
    const fee = EVM_NATIVE_TRANSFER_GAS * gasPrice
    const reserve = keep
      ? ZEC_LEG_KEEP_GAS * (gasPrice > ZEC_KEEP_GAS_PRICE_MIN ? gasPrice : ZEC_KEEP_GAS_PRICE_MIN)
      : 0n
    if (keep && balance <= fee + reserve) {
      // Nothing above the gas it keeps: the withdrawal is done.
      const last = leg.unwind.deposits.at(-1)
      if (last && last.outcome !== 'settled') return loop
      return update(current => transitionTaskUnwind(current, leg.legIndex, 'swept', this.now()))
    }
    if (balance <= fee) {
      return update(current =>
        transitionTaskUnwind(current, leg.legIndex, 'blocked', this.now(), 'dust')
      )
    }
    const backoffKey = `${loop.loopId}:${leg.legIndex}`
    const backoff = this.sweepBackoff.get(backoffKey)
    if (backoff && backoff.retryAt > this.now()) {
      if (backoff.error) this.notices.set(loop.loopId, backoff.error)
      return loop
    }
    const waiting = await this.waitForReturnGap(loop, leg, 'send')
    if (waiting) return waiting
    const retryAt = this.now() + SWEEP_RETRY_BACKOFF_MS
    this.sweepBackoff.set(backoffKey, { retryAt })
    try {
      const sent = await this.sendEvmSweep(
        loop,
        task,
        leg,
        gasPrice,
        (balance - fee - reserve).toString()
      )
      this.followLeg(sent, leg.legIndex, 'sweep')
      return sent
    } catch (error) {
      const minutes = Math.ceil(SWEEP_RETRY_BACKOFF_MS / 60_000)
      this.sweepBackoff.set(backoffKey, {
        retryAt,
        error: `Return to Shield failed for task address ${leg.legIndex + 1}: ${errorMessage(error)}. Retrying within ${minutes} minutes.`
      })
      throw error
    }
  }

  private async sendEvmTrade(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    input: TaskFundingTradeInput
  ): Promise<TaskFundingTradeResult> {
    const sell = input.inputMint !== null
    const token = normalizeEvmToken((sell ? input.inputMint : input.outputMint)!)
    const sent = sell
      ? await this.sendEvmSale(loop, task, leg, 'trade', token, input.amountIn, input.slippageBps)
      : await this.sendEvmBuy(loop, task, leg, token, input.amountIn, input.slippageBps)
    const pending = sent.loop.legs.find(candidate => candidate.legIndex === leg.legIndex)?.pending
    if (!pending) throw new Error('Trade was not recorded')
    return Object.freeze({ signature: pending.signature, ...sent.result })
  }

  private async sendEvmBuy(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    token: string,
    amountIn: string,
    slippageBps: number
  ): Promise<EvmTradeSent> {
    const zec = loop.evmPay === 'zec'
    if (zec && !zecSwapped(leg)) {
      throw new EvmTradeRefusedError(`Task address ${leg.legIndex + 1} ${ZEC_NOT_READY}`)
    }
    const reads = this.readLegForSend(leg)
    const plan = await planEvmTrade(
      this.requireEvm(),
      {
        side: 'buy',
        token,
        leg: leg.address,
        amountIn,
        slippageBps,
        nowMs: this.now(),
        pay: zec ? 'zec' : 'bnb'
      },
      this.venues
    )
    // The leg approves bnbZEC for every venue before it trades, so a buy never waits on one.
    if (plan.spender && BigInt(plan.allowance ?? '0') < BigInt(plan.amountIn)) {
      throw new EvmTradeRefusedError(`Task address ${leg.legIndex + 1} ${ZEC_NOT_READY}`)
    }
    const next = await this.sendEvmLegTransaction(
      loop,
      task,
      leg,
      'trade',
      plan,
      { amountRaw: plan.amountIn, outputMint: token },
      evmReturnGas(plan),
      reads
    )
    return { loop: next, result: tradeOutcome(plan) }
  }

  /**
   * Sells a token for what the task pays with, or USDT four.meme refunded or bnbZEC for BNB. A token
   * the leg has not yet let the trading contract take is approved first; that approval is the
   * transaction sent this time, and the sale follows on a later call.
   */
  private async sendEvmSale(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    kind: 'trade' | 'swap-back',
    token: string,
    amountIn: string,
    slippageBps: number = loop.slippageBps
  ): Promise<EvmTradeSent> {
    const evm = this.requireEvm()
    const reads = this.readLegForSend(leg)
    const sale = { leg: leg.address, amountIn, slippageBps, nowMs: this.now() }
    const plan =
      token === FOUR_MEME_BSC.usdt
        ? await planEvmUsdtSale(evm, sale)
        : token === FOUR_MEME_BSC.zec
          ? await planEvmZecSale(evm, sale)
          : await planEvmTrade(
              evm,
              { ...sale, side: 'sell', token, pay: loop.evmPay === 'zec' ? 'zec' : 'bnb' },
              this.venues
            )
    const spender = plan.spender!
    const allowance =
      plan.allowance === undefined
        ? await readEvmTokenAllowance(evm, token, leg.address, spender)
        : BigInt(plan.allowance)
    if (allowance < BigInt(plan.amountIn)) {
      const next = await this.sendEvmLegTransaction(
        loop,
        task,
        leg,
        'approve',
        planEvmApprove(token, spender),
        { mint: token },
        0n,
        reads,
        kind
      )
      return {
        loop: next,
        result: { outAmount: '0', minAmountOut: '0', router: plan.route, approval: true }
      }
    }
    const next = await this.sendEvmLegTransaction(
      loop,
      task,
      leg,
      kind,
      plan,
      { amountRaw: plan.amountIn, mint: token },
      0n,
      reads
    )
    return { loop: next, result: tradeOutcome(plan) }
  }

  /** What a leg's next transaction needs besides its plan, read while the plan is made. */
  private readLegForSend(leg: TaskFundingLeg): EvmLegReads {
    const evm = this.requireEvm()
    const reads = {
      gasPrice: evm.getGasPrice().then(BigInt),
      balance: evm.getBalance(leg.address).then(BigInt),
      nonce: evm.getNonce(leg.address, 'pending')
    }
    // A plan that fails first leaves them unread.
    for (const read of Object.values(reads)) read.catch(() => {})
    return reads
  }

  /**
   * Signs and sends one transaction the wallet built for a leg. The call is simulated from the
   * leg first, its gas sets the most it can cost, and the leg must hold that on top of the value,
   * and on top of that the gas it must keep for later transactions.
   */
  private async sendEvmLegTransaction(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    kind: 'trade' | 'swap-back' | 'approve' | 'zec-swap',
    // A gas limit the plan already estimated for this exact call saves estimating it again.
    plan: EvmCallPlan & Readonly<{ gasLimit?: string }>,
    extra: Pick<TaskPendingTransaction, 'amountRaw' | 'mint' | 'outputMint'>,
    keepGas: bigint = 0n,
    reads: EvmLegReads = this.readLegForSend(leg),
    // An approval: the sale it lets through, so it is recorded only while that sale could go out.
    sale?: 'trade' | 'swap-back'
  ): Promise<TaskFundingLoop> {
    assertEvmTaskCall(plan, leg.address)
    const evm = this.requireEvm()
    const [gasPrice, gasLimit, balance, nonce] = await Promise.all([
      reads.gasPrice,
      plan.gasLimit === undefined
        ? estimateEvmGasLimit(evm, leg.address, plan)
        : BigInt(plan.gasLimit),
      reads.balance,
      reads.nonce
    ])
    const { transaction, maximumFee } = buildEvmLegTransaction(plan, {
      nonce,
      balance,
      gasPrice,
      gasLimit,
      keepGas
    })
    const signed = await evm.sign({
      scope: loop.scope,
      appId: this.legAppId(loop, task, leg),
      transaction,
      check: summary => assertEvmLegSummary(summary, { from: leg.address, transaction })
    })
    const next = await this.options.store.update(loop.loopId, current =>
      recordTaskPendingTransaction(
        current,
        leg.legIndex,
        {
          kind,
          signature: signed.hash,
          signedTransaction: signed.signedTransaction,
          nonce,
          sentAt: this.now(),
          feeLamports: maximumFee.toString(),
          ...extra
        },
        this.now(),
        sale
      )
    )
    return this.broadcastRecorded(next, leg.legIndex, signed)
  }

  /**
   * Sends a leg transaction the loop has recorded. One that every node refused never left the
   * wallet: it is forgotten and refused in the wallet's own words, so the leg is free again. One
   * that a node may have taken stays in flight.
   */
  private async broadcastRecorded(
    loop: TaskFundingLoop,
    legIndex: number,
    signed: Readonly<{ signedTransaction: string; hash: string }>
  ): Promise<TaskFundingLoop> {
    try {
      await this.requireEvm().broadcast(signed.signedTransaction)
      return loop
    } catch (error) {
      if (!(error instanceof EvmTransactionRejectedError)) return loop
    }
    await this.options.store.update(loop.loopId, current =>
      current.legs.find(leg => leg.legIndex === legIndex)?.pending?.signature === signed.hash
        ? discardTaskPendingTransaction(current, legIndex, signed.hash, this.now())
        : current
    )
    throw new EvmTradeRefusedError(EVM_TRANSACTION_REFUSED)
  }

  private async sendEvmSweep(
    loop: TaskFundingLoop,
    task: TaskPeaTask,
    leg: TaskFundingLeg,
    gasPrice: bigint,
    value: string
  ): Promise<TaskFundingLoop> {
    const evm = this.requireEvm()
    const asset = loop.principal
    const deposit = await this.options.shield.createExternalDeposit({
      network: loop.scope.network,
      keyDomainId: loop.scope.keyDomainId,
      accountId: loop.scope.accountId,
      source: {
        chainId: evm.chainId,
        chainName: asset.chainName,
        assetId: asset.assetId,
        protocolAssetId: asset.protocolAssetId,
        amountRaw: value
      },
      // A task funded from Shield ZEC goes back to Shield as ZEC.
      ...(loop.shieldAsset
        ? {
            destination: {
              assetId: loop.shieldAsset.assetId,
              protocolAssetId: loop.shieldAsset.protocolAssetId
            }
          }
        : {}),
      refundAddress: leg.address
    })
    const minimum = deposit.quote.quote.minAmountIn ?? deposit.amountRaw
    if (BigInt(value) < BigInt(minimum)) {
      // A withdrawal too small for Shield to take is done: the leg keeps it and trades on.
      return this.options.store.update(loop.loopId, current =>
        leg.unwind.keep
          ? transitionTaskUnwind(current, leg.legIndex, 'swept', this.now())
          : transitionTaskUnwind(current, leg.legIndex, 'blocked', this.now(), 'dust')
      )
    }
    // A deposit address with code could spend more than a plain transfer's gas and leave dust.
    if ((await evm.getCode(deposit.depositAddress)) !== '0x') {
      throw new Error('The Shield deposit address is a contract; the sweep waits for a new one')
    }
    const transaction = Object.freeze({
      nonce: await evm.getNonce(leg.address, 'pending'),
      gasPrice: gasPrice.toString(),
      gasLimit: EVM_NATIVE_TRANSFER_GAS.toString(),
      to: deposit.depositAddress,
      value,
      input: '0x'
    })
    const signed = await evm.sign({
      scope: loop.scope,
      appId: this.legAppId(loop, task, leg),
      transaction,
      check: summary => assertEvmSweepSummary(summary, { from: leg.address, transaction })
    })
    const next = await this.options.store.update(loop.loopId, current =>
      recordTaskPendingTransaction(
        current,
        leg.legIndex,
        {
          kind: 'sweep',
          signature: signed.hash,
          signedTransaction: signed.signedTransaction,
          nonce: transaction.nonce,
          sentAt: this.now(),
          feeLamports: (EVM_NATIVE_TRANSFER_GAS * gasPrice).toString(),
          amountRaw: value,
          depositId: deposit.depositId
        },
        this.now()
      )
    )
    this.sweepBackoff.delete(`${loop.loopId}:${leg.legIndex}`)
    return this.broadcastRecorded(next, leg.legIndex, signed)
  }

  // ---- Helpers -------------------------------------------------------------------------------

  private matchesDelivery(
    plan: Readonly<{
      amountRaw: string
      recipient: string
      externalRecipient?: string
      minimumOutputRaw: string
    }>,
    leg: TaskFundingLeg,
    delivery: TaskDelivery
  ): boolean {
    return (
      plan.amountRaw === delivery.amountRaw &&
      plan.recipient === leg.address &&
      plan.externalRecipient === leg.address &&
      BigInt(plan.minimumOutputRaw) * 10_000n >=
        BigInt(delivery.minimumOutputRaw) * (10_000n - QUOTE_DRIFT_BPS)
    )
  }

  /**
   * Settles an attempt as failed only once Shield cancels its plan, which succeeds solely for a
   * plan nobody confirmed; a plan that may have been signed stays under observation instead.
   */
  private async abandonUnsigned(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    delivery: TaskDelivery,
    planId: string,
    failureStatus: string
  ): Promise<TaskFundingLoop> {
    try {
      await this.options.shield.cancel(planId)
    } catch (error) {
      this.notices.set(loop.loopId, errorMessage(error))
      return loop
    }
    return this.settleDelivery(loop, leg.legIndex, delivery.kind, {
      outcome: 'failed',
      failureStatus
    })
  }

  private isDrillHold(loop: TaskFundingLoop, legIndex: number, delivery: TaskDelivery): boolean {
    return (
      loop.drill?.legIndex === legIndex &&
      delivery.kind === 'principal' &&
      delivery.attempts.length <= 1 &&
      delivery.attempts[0]?.outcome === undefined
    )
  }

  private shieldScope(scope: TaskPeaScope) {
    return { network: scope.network, keyDomainId: scope.keyDomainId, accountId: scope.accountId }
  }

  private randomFraction(): number {
    const bytes = (
      this.options.randomBytes ?? (length => crypto.getRandomValues(new Uint8Array(length)))
    )(4)
    return (
      (((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0) / 0x1_0000_0000
    )
  }

  private shuffled<T>(items: readonly T[]): T[] {
    const order = [...items]
    for (let index = order.length - 1; index > 0; index -= 1) {
      const other = Math.floor(this.randomFraction() * (index + 1))
      ;[order[index], order[other]] = [order[other]!, order[index]!]
    }
    return order
  }

  /**
   * These legs, those funded, in random order: the first starts now, each next a random gap later.
   * A task found on chain was funded before this device knew of it.
   */
  private unwindSchedule(
    loop: TaskFundingLoop,
    now: number,
    legIndexes: readonly number[]
  ): Map<number, number> {
    const legs = this.shuffled(
      loop.legs
        .filter(
          leg =>
            legIndexes.includes(leg.legIndex) &&
            (loop.recoveredAt !== undefined ||
              leg.deliveries.some(delivery => delivery.state === 'arrived'))
        )
        .map(leg => leg.legIndex)
    )
    const schedule = new Map<number, number>()
    let at = now
    legs.forEach((legIndex, position) => {
      if (position > 0) {
        at += TASK_STEP_GAP_MIN_MS + this.randomOffset(TASK_STEP_GAP_MAX_MS - TASK_STEP_GAP_MIN_MS)
      }
      schedule.set(legIndex, at)
    })
    return schedule
  }

  /**
   * Holds a step of one leg until the same step of the others is far enough behind it: it waits
   * while another leg's is in flight, and when it comes too early, until a random time past the
   * minimum gap after the latest one that landed, which `defer` stores with the loop. Null means it
   * may go now.
   */
  private async waitForGap(
    loop: TaskFundingLoop,
    opensAt: number | null,
    defer: (current: TaskFundingLoop, until: number, now: number) => TaskFundingLoop
  ): Promise<TaskFundingLoop | null> {
    if (opensAt === null) return loop
    const now = this.now()
    if (opensAt <= now) return null
    const until = opensAt + this.randomOffset(TASK_STEP_GAP_MAX_MS - TASK_STEP_GAP_MIN_MS)
    return this.options.store.update(loop.loopId, current => defer(current, until, now))
  }

  /**
   * Staggered starts alone do not keep legs apart on chain: a leg that sells tokens first sweeps
   * later than one that holds only the native coin, and legs held back by a locked wallet or a
   * failed sweep all go together once they can. So each sweep waits for the other legs' sweeps.
   */
  private waitForReturnGap(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg,
    step: TaskStep
  ): Promise<TaskFundingLoop | null> {
    return this.waitForGap(loop, taskStepOpensAt(loop, leg.legIndex, step), (current, until, now) =>
      deferTaskUnwind(current, leg.legIndex, until, now)
    )
  }

  /**
   * Release times alone do not keep funding apart on chain: the deposit service takes longer for
   * some deliveries than others, and deliveries held back by a locked wallet or a sleeping computer
   * all come due together. So a leg's funding waits for the other legs' funding to land. While one
   * is in flight nobody knows when it lands, but nothing can follow it sooner than the minimum gap
   * from now, so the leg holds at least that long and shows when it looks again.
   */
  private waitForFundingGap(
    loop: TaskFundingLoop,
    leg: TaskFundingLeg
  ): Promise<TaskFundingLoop | null> {
    return this.waitForGap(
      loop,
      taskFundingOpensAt(loop, leg.legIndex) ?? this.now() + TASK_STEP_GAP_MIN_MS,
      (current, until, now) => deferTaskFunding(current, leg.legIndex, until, now)
    )
  }

  private randomOffset(windowMs: number): number {
    return windowMs <= 0 ? 0 : Math.floor(this.randomFraction() * windowMs)
  }

  // Lowers an amount by less than one round unit without landing on a round value.
  private nudge(amountRaw: string, unit: bigint): string {
    const amount = BigInt(amountRaw)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const shift = 1n + BigInt(Math.floor(this.randomFraction() * Number(unit - 1n)))
      if ((amount - shift) % unit !== 0n && amount - shift > 0n) return (amount - shift).toString()
    }
    throw new Error('Task funding amounts could not avoid round or repeated values')
  }

  // `paid` leaves Shield and reaches the legs as `asset`; they differ when Shield ZEC funds BNB.
  private async previewDeliveries(
    context: TaskFundingContext,
    chainId: string,
    paid: TaskFundingAsset,
    asset: TaskFundingAsset,
    legs: readonly string[],
    amounts: readonly string[],
    slippageBps: number
  ): Promise<
    readonly Readonly<{
      delivery: Readonly<{ amountRaw: string; expectedOutputRaw: string; minimumOutputRaw: string }>
      expiresAt: number
    }>[]
  > {
    const route = {
      chainId,
      chainName: asset.chainName,
      assetId: asset.assetId,
      protocolAssetId: asset.protocolAssetId
    }
    const source = paid === asset ? route : shieldRoute(paid)
    const current = [...amounts]
    const unit = taskFundingRoundUnit(paid.decimals)
    for (let round = 0; round < MAX_PREVIEW_ROUNDS; round += 1) {
      const previews: ConfidentialFundingPreview[] = []
      for (let index = 0; index < legs.length; index += 1) {
        previews.push(
          await this.options.shield.preview({
            network: context.scope.network,
            keyDomainId: context.scope.keyDomainId,
            accountId: context.scope.accountId,
            operation: 'withdraw',
            sourceDomain: 'shield',
            destinationDomain: 'public',
            source: { ...source, amountRaw: current[index] },
            destination: route,
            slippageBps,
            externalRecipient: legs[index]
          })
        )
      }
      // What lands on chain must also avoid round and repeated amounts.
      const unsafe = findUnsafeTaskFundingAmounts(
        previews.map(preview => preview.amountOutRaw),
        asset.decimals
      )
      if (unsafe.length === 0) {
        return Object.freeze(
          previews.map((preview, index) =>
            Object.freeze({
              delivery: Object.freeze({
                amountRaw: current[index],
                expectedOutputRaw: preview.amountOutRaw,
                minimumOutputRaw: preview.minimumOutputRaw
              }),
              expiresAt: preview.expiresAt
            })
          )
        )
      }
      for (const index of unsafe) current[index] = this.nudge(current[index], unit)
      if (findUnsafeTaskFundingAmounts(current, paid.decimals).length > 0) {
        throw new Error('Task funding amounts could not avoid round or repeated values')
      }
    }
    throw new Error('Task funding amounts could not avoid round or repeated values')
  }

  private async requireLoop(loopId: string): Promise<TaskFundingLoop> {
    const loop = await this.options.store.get(loopId)
    if (!loop) throw new Error('Task funding loop does not exist')
    return loop
  }

  private async requireActiveLoop(
    loopId: string,
    stage: 'funding' | 'unwinding'
  ): Promise<TaskFundingLoop> {
    const loop = await this.requireLoop(loopId)
    const refusal = accountRefusal(loop, await this.options.loadContext())
    if (refusal) throw new Error(refusal)
    if (loop.stage !== stage) throw new Error(`Task funding loop is not ${stage}`)
    return loop
  }

  private view(loop: TaskFundingLoop): TaskFundingLoopView {
    const failures = this.workFailures.get(loop.loopId) ?? []
    const notice = [
      failures.length > 0 ? `Work swap failed. ${failures.join(' ')}` : undefined,
      this.notices.get(loop.loopId)
    ]
      .filter(Boolean)
      .join(' ')
    return Object.freeze({
      loop,
      latency: summarizeTaskFundingLatency(loop),
      friction: computeTaskFundingFriction(loop),
      ...(notice ? { notice } : {}),
      ...(loop.evmPay === 'zec'
        ? {
            zecReady: Object.freeze(
              loop.legs
                .filter(leg => this.zecReady.has(`${loop.loopId}:${leg.legIndex}`))
                .map(leg => leg.legIndex)
            )
          }
        : {})
    })
  }
}
