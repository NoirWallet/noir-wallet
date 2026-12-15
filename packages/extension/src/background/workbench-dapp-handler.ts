import {
  TASK_PEA_LEG_FAMILIES,
  TASK_PEA_SCENES,
  type TaskPeaLeg,
  type TaskPeaScope,
  type TaskPeaTask
} from '@/core/accounts/task-pea'
import {
  createTaskPeaAuthorization,
  MAX_TASK_PEA_AUTHORIZATION_MS,
  parseTaskPeaEvmPolicy,
  parseTaskPeaSolanaPolicy,
  taskPeaNativeSpend,
  TaskPeaTradeDeniedError,
  type TaskPeaSolanaPolicy
} from '@/core/accounts/task-pea-authorization'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import {
  MAX_TASK_LEG_HELD_TOKENS,
  principalInShield,
  taskFundingFamily,
  type TaskFundingLoop
} from '@/core/services/task-funding'
import {
  returnAfter,
  TASK_WALLETS_CLOSED_RETENTION_MS,
  taskStatus,
  toShieldRaw
} from '@/core/services/task-funding/task-wallets'
import type { ChainId } from '@/core/chains/domain'
import { Caip25ProviderError } from '@/core/dapp/caip25'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import { isWorkbenchOrigin } from '@/core/dapp/first-party-policy'
import type { WorkbenchRuntimeMethod } from '@/core/dapp/workbench'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import {
  EvmTradeRefusedError,
  MIN_TASK_KEYS_PASSWORD_LENGTH,
  normalizeEvmToken,
  type TaskKeysAccount
} from '@noir-wallet/bsc-trade'
import { APPROVAL_WINDOW_TIMEOUT_MS } from './pending-requests'
import {
  TaskAddressesUsedError,
  TaskRefusedError,
  type TaskFundingLoopService,
  type TaskFundingLoopView
} from './task-funding-loop'
import type { TaskPeaService } from './task-pea'
import {
  TaskPeaNotAuthorizedError,
  TaskPeaTransactionRejectedError,
  type SignedTaskPeaTransaction,
  type TaskPeaSigningService
} from './task-pea-signing'
import type { WorkbenchConnectionStore } from './workbench-connections'

/** Why the active account cannot use the workbench; the page shows it as is. */
export const WORKBENCH_ACCOUNT_UNAVAILABLE =
  'The active account cannot create task addresses; use a recovery phrase wallet.'
// The page recognizes this text to offer its connect button, so keep it stable.
const NOT_CONNECTED = 'Connect Noir Wallet to this site first.'

const MIN_AUTHORIZATION_MS = 60_000
// BSC task legs live on BNB Smart Chain mainnet; the wallet names the chain, never the page.
const BSC_CHAIN_ID = 'eip155:56'
const BSC_CHAIN_NAME = 'BNB Smart Chain'
// A Solana transaction is at most 1232 bytes, which is 1644 base64 characters.
const MAX_TRANSACTION_BASE64_LENGTH = 1_644

export interface WorkbenchTaskContext {
  readonly scope: TaskPeaScope
  readonly solanaChainId: ChainId
  readonly solanaChainName: string
}

/** The active account: its scope stays in the wallet, the page only ever sees the two names. */
export interface WorkbenchAccount {
  readonly scope: TaskPeaScope
  readonly walletName: string
  readonly accountName: string
}

export interface WorkbenchConnectApprovalData {
  readonly walletName: string
  readonly accountName: string
}

type WorkbenchConnectionView = (
  | Readonly<{
      status: 'connected'
      walletName: string
      accountName: string
      autoLockMs?: number
      pauseAfterMs?: number
      canExportTaskKeys: true
      needsBatchSearch?: true
    }>
  | Readonly<{ status: 'disconnected' }>
  | Readonly<{ status: 'locked' }>
  | Readonly<{ status: 'unavailable'; reason: string }>
) &
  Readonly<{ walletVersion?: string }>

function sameAccount(left: TaskPeaScope, right: TaskPeaScope): boolean {
  return (
    left.network === right.network &&
    left.keyDomainId === right.keyDomainId &&
    left.accountId === right.accountId
  )
}

export interface TaskAuthorizationApprovalData {
  // On BSC, tokenCaps lists the tokens the wallet may buy (amounts 0), lamportsCap is the BNB the
  // buys may spend in wei, and there are no destinations or priority fees.
  readonly chain: 'solana' | 'bsc'
  readonly taskSequence: number
  readonly scene: TaskPeaTask['scene']
  readonly chainName: string
  readonly legs: readonly Readonly<{ legIndex: number; address: string }>[]
  readonly destinations: readonly string[]
  readonly lamportsCap: string
  readonly tokenCaps: TaskPeaSolanaPolicy['tokenCaps']
  readonly maxPriorityFeeLamports: string
  readonly durationMs: number
}

export interface TaskFundingApprovalData {
  readonly phase: 'fund' | 'return'
  // Funding a paused task again: only what is still to leave Shield.
  readonly resume?: true
  readonly taskSequence: number
  readonly scene: TaskPeaTask['scene']
  readonly chainName: string
  readonly symbol: string
  readonly decimals: number
  // Total leaving Shield when funding; omitted when returning, since chain state decides it.
  readonly totalRaw?: string
  readonly spreadMs?: number
  // Funding: how late a step may run before the task pauses, so that continuing it asks again.
  readonly pauseAfterMs?: number
  // Funding for the first time: the user can approve until then.
  readonly approveBy?: number
  readonly legs: readonly Readonly<{ legIndex: number; address: string; amountRaw?: string }>[]
  // Returning a BSC task: the tokens the user named that its addresses hold, sold back first.
  readonly sellTokens?: readonly string[]
  // Returning a task found on chain, whose other tokens the wallet cannot see and leaves in place.
  readonly recovered?: true
}

export type WorkbenchTaskFunding = Pick<
  TaskFundingLoopService,
  | 'createTask'
  | 'createReview'
  | 'approve'
  | 'discard'
  | 'trade'
  | 'endTask'
  | 'continueTask'
  | 'returnLegs'
  | 'findTaskLoop'
  | 'taskLoops'
  | 'viewTaskLoop'
  | 'legHoldings'
  | 'recoverTasks'
  | 'heldTokens'
>

/** What the key export window shows: the task and its addresses. */
export interface TaskKeyExportApprovalData {
  readonly taskSequence: number
  readonly scene: TaskPeaTask['scene']
  readonly legs: readonly Readonly<{ legIndex: number; address: string }>[]
}

export interface TaskKeyExportInput {
  readonly scope: TaskPeaScope
  readonly taskSequence: number
  readonly accounts: readonly TaskKeysAccount[]
  // The wallet password the user typed in the export window.
  readonly password: string
  // Encrypts the key file; null leaves the keys in it readable.
  readonly filePassword: string | null
}

// Moving funds out of Shield quotes a little slippage on the way to the leg.
const FUNDING_SLIPPAGE_BPS = 100
// Memecoin pools move fast; the wallet still never accepts more than this per trade.
const MAX_TRADE_SLIPPAGE_BPS = 500
const MAX_SPREAD_MS = 50 * 60_000
// Smallest amount worth sending to a leg: below this the deposit service will not quote it.
const MIN_FUNDING_LAMPORTS_PER_LEG = 5_000_000n
// 0.002 BNB: above the deposit service's minimum with room for the leg's own fees.
const MIN_FUNDING_WEI_PER_LEG = 2_000_000_000_000_000n

type TaskChain = 'solana' | 'bsc'

/** A task of only EVM legs is funded and traded on BSC; any other task on Solana, as before. */
function taskChain(task: TaskPeaTask): TaskChain {
  return task.legs.every(leg => leg.family === 'evm') ? 'bsc' : 'solana'
}

export interface WorkbenchDAppHandlerOptions {
  readonly tasks: Pick<
    TaskPeaService,
    'createTask' | 'listTasks' | 'authorizeTask' | 'retireLegs' | 'reserveTrade'
  >
  // Shield funding exists only on mainnet builds.
  readonly funding: () => WorkbenchTaskFunding | null
  // Builds without Solana operations create BSC tasks only. Defaults to true.
  readonly solanaTasksEnabled?: boolean
  readonly approveFunding: (origin: string, data: TaskFundingApprovalData) => Promise<boolean>
  readonly signing: Pick<TaskPeaSigningService, 'signSolanaTransaction' | 'signRelayLaneProof'>
  // Resolves the active software account; throws a provider error when that is unavailable.
  readonly loadContext: () => Promise<WorkbenchTaskContext>
  // Reads the active account from wallet metadata, locked or not, without opening any window;
  // null when it cannot hold task addresses. Agrees with loadContext on which account that is.
  readonly readAccount: () => Promise<WorkbenchAccount | null>
  readonly isUnlocked: () => Promise<boolean>
  // How long the wallet stays unlocked without use, in ms (0: never). A connected site plans its
  // tasks around it: scheduled steps wait while the wallet is locked.
  readonly readAutoLockMs?: () => Promise<number>
  // How late a task's scheduled step may run before the task pauses, in ms. A connected site shows
  // it; only the wallet's settings change it.
  readonly readPauseAfterMs?: () => Promise<number>
  // The test build's version, for the page to tell its user about a newer one; unset in releases.
  readonly walletVersion?: string
  // Whether the account's tasks were already looked for on chain on this device. Until then a
  // connected site is told to ask for it.
  readonly wasSearched?: (scope: TaskPeaScope) => Promise<boolean>
  // Which accounts each site is connected to.
  readonly connections: WorkbenchConnectionStore
  // Shows the connect window for the named wallet and account; false when the user declines.
  readonly approveConnection: (
    origin: string,
    data: WorkbenchConnectApprovalData
  ) => Promise<boolean>
  // Opens Noir Wallet's unlock window when it is locked and waits; rejects with an
  // Eip1193ProviderError 4001 if the user closes it. Called before every request the page makes
  // on the user's behalf.
  readonly ensureUnlocked?: () => Promise<void>
  readonly approveAuthorization: (
    origin: string,
    data: TaskAuthorizationApprovalData
  ) => Promise<boolean>
  // The window where the user chooses how to save a task's key file and types the wallet password.
  // `submit` runs each time the user confirms there and answers the window, which stays open after
  // a failed one. Resolves with whether one succeeded before the window closed.
  readonly approveKeyExport: (
    origin: string,
    data: TaskKeyExportApprovalData,
    submit: (input: unknown) => Promise<unknown>
  ) => Promise<boolean>
  // The key file of a task's addresses, after the Worker checks the password.
  readonly exportTaskKeys: (input: TaskKeyExportInput) => Promise<string>
  // Reads chain state: a leg may retire only once it holds no SOL and no token accounts.
  readonly isSolanaLegEmpty: (address: string, chainId: ChainId) => Promise<boolean>
  // What a funded leg holds now, read through the wallet's own RPC.
  readonly readSolanaLegHoldings: (address: string) => Promise<LegHoldings>
  readonly now?: () => number
}

function invalidParams(message: string): never {
  throw new Caip25ProviderError(-32602, message)
}

// Refusals the wallet words itself: the user said no, the site may not, the build cannot, or the
// params are invalid. The page shows their message as the wallet's reason.
const WALLET_REFUSAL_CODES: ReadonlySet<number> = new Set([4001, 4100, 4200, -32602])

/**
 * The failure as the page receives it. A refusal the wallet worded keeps its code and words; any
 * other failure may quote a node or a contract, such as a revert reason, so it becomes the
 * wallet's generic answer.
 */
function pageError(error: unknown): Caip25ProviderError {
  if (error instanceof Caip25ProviderError && WALLET_REFUSAL_CODES.has(error.code)) return error
  if (error instanceof TaskRefusedError) return new Caip25ProviderError(4100, error.message)
  // The wallet's shared unlock window refuses in the EVM provider's terms.
  if (error instanceof Eip1193ProviderError && error.code === 4001) {
    return new Caip25ProviderError(4001, error.message)
  }
  return new Caip25ProviderError(-32603, 'Noir Wallet could not complete the request.')
}

const MAX_PASSWORD_BYTES = 1024 * 1024

// What the user confirmed in the key export window; what is wrong with it shows there.
function readKeyExportSubmission(
  value: unknown
): Readonly<{ password: string; filePassword: string | null }> {
  const record = readRecord(value, 'key export')
  assertExactKeys(record, ['password', 'filePassword'], [], 'key export')
  const { password, filePassword } = record
  if (!isPassword(password)) throw new Error('Enter the wallet password.')
  if (
    filePassword !== null &&
    (!isPassword(filePassword) || filePassword.length < MIN_TASK_KEYS_PASSWORD_LENGTH)
  ) {
    throw new Error(`Use at least ${MIN_TASK_KEYS_PASSWORD_LENGTH} characters.`)
  }
  return { password, filePassword }
}

function isPassword(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    new TextEncoder().encode(value).byteLength <= MAX_PASSWORD_BYTES
  )
}

function parseParams<T>(
  params: unknown,
  label: string,
  parse: (record: Record<string, unknown>) => T
): T {
  try {
    return parse(readRecord(params, label))
  } catch (error) {
    if (error instanceof Caip25ProviderError) throw error
    invalidParams(`Invalid ${label}.`)
  }
}

function readNoParams(params: unknown, label: string): void {
  parseParams(params ?? {}, label, record => {
    assertExactKeys(record, [], [], 'params')
    return null
  })
}

function readTaskSequence(record: Record<string, unknown>): number {
  return readSafeInteger(record.taskSequence, 'taskSequence', 0x7fffffff)
}

function readLegIndexes(value: unknown): readonly number[] {
  const legIndexes = readArray(
    value,
    'legIndexes',
    item => readSafeInteger(item, 'legIndex', MAX_TASK_PEA_LEGS - 1),
    MAX_TASK_PEA_LEGS
  )
  if (legIndexes.length === 0 || new Set(legIndexes).size !== legIndexes.length) {
    throw new Error('legIndexes must be non-empty and unique')
  }
  return legIndexes
}

// Token contracts the user names to sell back on a BSC task's return; the chain cannot list them.
function readSellTokens(value: unknown): readonly string[] {
  const tokens = readArray(
    value,
    'sellTokens',
    (item, index) => normalizeEvmToken(readString(item, `sellTokens[${index}]`, 42)),
    MAX_TASK_LEG_HELD_TOKENS
  )
  if (new Set(tokens).size !== tokens.length) throw new Error('sellTokens must be unique')
  return tokens
}

// What a return window adds about tokens: the named ones any of these addresses holds, in the
// order they were named, and whether the task was found on chain.
function soldTokens(
  loop: TaskFundingLoop,
  sellTokens: readonly string[],
  held: ReadonlyMap<number, readonly string[]>
): Readonly<{ sellTokens?: readonly string[]; recovered?: true }> {
  const sold = sellTokens.filter(token => [...held.values()].some(tokens => tokens.includes(token)))
  return {
    ...(sold.length > 0 ? { sellTokens: Object.freeze(sold) } : {}),
    ...(loop.recoveredAt !== undefined ? { recovered: true as const } : {})
  }
}

function publicLeg(leg: TaskPeaLeg) {
  return Object.freeze({
    legIndex: leg.legIndex,
    family: leg.family,
    address: leg.address,
    state: leg.state
  })
}

export interface LegHoldings {
  readonly lamports: string
  readonly tokens: readonly Readonly<{ mint: string; amountRaw: string; decimals: number }>[]
}

/** Every live task, and tasks created or returned to Shield in the last week. */
function isListedTask(task: TaskPeaTask, loop: TaskFundingLoop | null, now: number): boolean {
  switch (taskStatus(loop)) {
    case 'created':
      return now - task.createdAt < TASK_WALLETS_CLOSED_RETENTION_MS
    case 'done':
      return now - (loop?.closedAt ?? 0) < TASK_WALLETS_CLOSED_RETENTION_MS
    default:
      return true
  }
}

// What a page may see of one of the account's tasks; a trading permission only when it is its own.
function publicTask(task: TaskPeaTask, loop: TaskFundingLoop | null, origin: string) {
  const grant = task.authorization?.origin === origin ? task.authorization : undefined
  const approved = loop !== null && loop.stage !== 'review'
  return Object.freeze({
    taskSequence: task.taskSequence,
    chain: taskChain(task),
    scene: task.scene,
    createdAt: task.createdAt,
    legs: Object.freeze(task.legs.map(publicLeg)),
    status: taskStatus(loop),
    ...(loop?.pause ? { pause: Object.freeze({ ...loop.pause }) } : {}),
    ...(task.recoveredAt !== undefined ? { recoveredAt: task.recoveredAt } : {}),
    ...(approved && loop.recoveredAt === undefined
      ? {
          plannedRaw: loop.legs
            .flatMap(leg => leg.deliveries.filter(delivery => delivery.kind === 'principal'))
            .reduce((sum, delivery) => sum + BigInt(delivery.amountRaw), 0n)
            .toString()
        }
      : {}),
    ...(grant
      ? {
          authorization: Object.freeze({
            expiresAt: grant.expiresAt,
            ...taskPeaNativeSpend(grant),
            tokens: Object.freeze(
              grant.evm
                ? [...grant.evm.tokens]
                : (grant.solana?.tokenCaps ?? []).map(cap => cap.mint)
            )
          })
        }
      : {})
  })
}

// What a page may see of a Shield-funded task: amounts, addresses and transaction ids only.
function publicFunding(
  view: TaskFundingLoopView,
  holdings: ReadonlyMap<number, LegHoldings> = new Map()
) {
  const loop: TaskFundingLoop = view.loop
  return Object.freeze({
    taskSequence: loop.taskSequence,
    chain: taskFundingFamily(loop) === 'evm' ? 'bsc' : 'solana',
    stage: loop.stage,
    status: taskStatus(loop),
    ...(loop.pause ? { pause: Object.freeze({ ...loop.pause }) } : {}),
    ...(loop.recoveredAt !== undefined ? { recoveredAt: loop.recoveredAt } : {}),
    ...(loop.unwindStartedAt !== undefined ? { returnStartedAt: loop.unwindStartedAt } : {}),
    symbol: loop.principal.symbol,
    decimals: loop.principal.decimals,
    legs: Object.freeze(
      loop.legs.map(leg => {
        const principal = leg.deliveries.find(item => item.kind === 'principal')
        const arrived = principal?.attempts.find(attempt => attempt.outcome === 'arrived')
        const submitted =
          arrived ?? [...(principal?.attempts ?? [])].reverse().find(item => item.submittedAt)
        return Object.freeze({
          legIndex: leg.legIndex,
          address: leg.address,
          plannedRaw: principal?.amountRaw ?? '0',
          // A task found on chain was funded before this device knew of it.
          delivery: principal?.state ?? 'none',
          receivedRaw: arrived?.receivedRaw ?? null,
          fundingTransaction: arrived?.transactionHash ?? null,
          // Timing, so the page can show what is scheduled and draw the run afterwards.
          ...(principal && principal.releaseAt > 0 ? { releaseAt: principal.releaseAt } : {}),
          ...(submitted?.submittedAt !== undefined ? { submittedAt: submitted.submittedAt } : {}),
          ...((arrived?.arrivedAt ?? arrived?.settledAt) !== undefined
            ? { arrivedAt: (arrived!.arrivedAt ?? arrived!.settledAt)! }
            : {}),
          pending: leg.pending
            ? Object.freeze({
                kind: leg.pending.kind,
                signature: leg.pending.signature,
                sentAt: leg.pending.sentAt
              })
            : null,
          transactions: Object.freeze(
            leg.transactions.map(record =>
              Object.freeze({
                kind: record.kind,
                signature: record.signature,
                outcome: record.outcome,
                feeLamports: record.feeLamports,
                at: record.at
              })
            )
          ),
          ...(holdings.has(leg.legIndex) ? { holdings: holdings.get(leg.legIndex) } : {}),
          unwind: leg.unwind.state,
          ...(leg.unwind.blockedReason ? { blockedReason: leg.unwind.blockedReason } : {}),
          returnedRaw: leg.unwind.deposits
            .reduce((sum, deposit) => sum + BigInt(deposit.settledOutputRaw ?? '0'), 0n)
            .toString(),
          toShieldRaw: toShieldRaw(leg, holdings.get(leg.legIndex) ?? null),
          ...(returnAfter(leg) !== null ? { returnAfter: returnAfter(leg)! } : {})
        })
      })
    ),
    ...(view.friction
      ? {
          friction: Object.freeze({
            fundedRaw: view.friction.fundedRaw,
            returnedRaw: view.friction.returnedRaw,
            networkFeesRaw: view.friction.networkFeesRaw,
            roundTripBps: view.friction.roundTripBps
          })
        }
      : {}),
    ...(view.notice ? { notice: view.notice } : {})
  })
}

export class WorkbenchDAppHandler {
  private readonly now: () => number

  constructor(private readonly options: WorkbenchDAppHandlerOptions) {
    this.now = options.now ?? Date.now
  }

  async request(
    request: Readonly<{ method: WorkbenchRuntimeMethod; params?: unknown }>,
    origin: string
  ): Promise<unknown> {
    try {
      return await this.handle(request, origin)
    } catch (error) {
      throw pageError(error)
    }
  }

  private async handle(
    request: Readonly<{ method: WorkbenchRuntimeMethod; params?: unknown }>,
    origin: string
  ): Promise<unknown> {
    if (!isWorkbenchOrigin(origin)) {
      throw new Caip25ProviderError(4200, 'This method is only available to the Noir workbench.')
    }
    // The page polls its connection and task progress; those reads need no unlock and must never
    // open a window.
    if (request.method === 'noir_getConnection') {
      return this.getConnection(request.params, origin)
    }
    if (request.method === 'noir_getTaskFunding') return this.getFunding(request.params, origin)
    if (request.method === 'noir_listTasks') return this.listTasks(request.params, origin)
    await this.options.ensureUnlocked?.()
    if (request.method === 'noir_connect') return this.connect(request.params, origin)
    if (request.method === 'noir_requestUnlock') {
      // Opening the unlock window, above, is all this asks; the wallet's own scheduled steps
      // resume once it is unlocked.
      readNoParams(request.params, 'noir_requestUnlock params')
      return { unlocked: true }
    }
    // Every other method acts for the active account, which must be connected to the site.
    const context = await this.options.loadContext()
    await this.requireConnected(origin, context.scope)
    switch (request.method) {
      case 'noir_provisionPeaBatch':
        return this.provision(request.params, context)
      case 'noir_authorizeWorkflowTask':
        return this.authorize(request.params, origin, context)
      case 'noir_signTaskTransactions':
        return this.signTransactions(request.params, origin, context)
      case 'noir_sweepAndRetirePeaBatch':
        return this.sweepAndRetire(request.params, context)
      case 'noir_proveTaskLanes':
        return this.proveLanes(request.params, origin, context)
      case 'noir_fundTaskFromShield':
        return this.fundFromShield(request.params, origin, context)
      case 'noir_swapOnTask':
        return this.swapOnTask(request.params, origin, context)
      case 'noir_returnTaskToShield':
        return this.returnToShield(request.params, origin, context)
      case 'noir_continueTask':
        return this.continueTask(request.params, origin, context)
      case 'noir_recoverTasks':
        return this.recoverTasks(request.params)
      case 'noir_exportTaskKeys':
        return this.exportKeys(request.params, origin, context)
    }
  }

  private async requireConnected(origin: string, scope: TaskPeaScope): Promise<void> {
    if (!(await this.options.connections.has(origin, scope))) {
      throw new Caip25ProviderError(4100, NOT_CONNECTED)
    }
  }

  private async requireAccount(): Promise<WorkbenchAccount> {
    const account = await this.options.readAccount()
    if (!account) throw new Caip25ProviderError(4100, WORKBENCH_ACCOUNT_UNAVAILABLE)
    return account
  }

  // Never opens a window: a locked wallet reports only that it is locked.
  private async getConnection(params: unknown, origin: string): Promise<WorkbenchConnectionView> {
    readNoParams(params, 'noir_getConnection params')
    return this.withVersion(await this.readConnectionView(origin))
  }

  private withVersion(view: WorkbenchConnectionView): WorkbenchConnectionView {
    const { walletVersion } = this.options
    return walletVersion === undefined ? view : Object.freeze({ ...view, walletVersion })
  }

  private async readConnectionView(origin: string): Promise<WorkbenchConnectionView> {
    if (!(await this.options.isUnlocked())) return Object.freeze({ status: 'locked' })
    const account = await this.options.readAccount()
    if (!account) {
      return Object.freeze({ status: 'unavailable', reason: WORKBENCH_ACCOUNT_UNAVAILABLE })
    }
    return (await this.options.connections.has(origin, account.scope))
      ? this.connectedView(account)
      : Object.freeze({ status: 'disconnected' })
  }

  private async connectedView(account: WorkbenchAccount): Promise<WorkbenchConnectionView> {
    const [autoLockMs, pauseAfterMs, searched] = await Promise.all([
      this.options.readAutoLockMs?.(),
      this.options.readPauseAfterMs?.(),
      this.options.funding() ? this.options.wasSearched?.(account.scope) : undefined
    ])
    return Object.freeze({
      status: 'connected',
      walletName: account.walletName,
      accountName: account.accountName,
      ...(autoLockMs === undefined ? {} : { autoLockMs }),
      ...(pauseAfterMs === undefined ? {} : { pauseAfterMs }),
      // Wallets from before the export do not say so, and the page then offers none.
      canExportTaskKeys: true,
      ...(searched === false ? { needsBatchSearch: true as const } : {})
    })
  }

  private async connect(params: unknown, origin: string): Promise<WorkbenchConnectionView> {
    readNoParams(params, 'noir_connect params')
    const account = await this.requireAccount()
    if (await this.options.connections.has(origin, account.scope)) {
      return this.withVersion(await this.connectedView(account))
    }
    const approved = await this.options.approveConnection(
      origin,
      Object.freeze({ walletName: account.walletName, accountName: account.accountName })
    )
    if (!approved) throw new Caip25ProviderError(4001, 'User rejected the connection.')
    // The window named one account; the user may have switched to another while it was open.
    const current = await this.requireAccount()
    if (!sameAccount(current.scope, account.scope)) {
      throw new Caip25ProviderError(4100, 'The active account changed. Connect again.')
    }
    await this.options.connections.put(origin, account.scope)
    return this.withVersion(await this.connectedView(current))
  }

  private requireFunding(): WorkbenchTaskFunding {
    const funding = this.options.funding()
    if (!funding) {
      throw new Caip25ProviderError(4200, 'Shield funding is unavailable in this wallet build.')
    }
    return funding
  }

  private async fundFromShield(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_fundTaskFromShield params', record => {
      // totalLamports funds a Solana task; totalRaw funds either, in the native coin's base unit.
      assertExactKeys(record, ['taskSequence'], ['totalLamports', 'totalRaw', 'spreadMs'], 'params')
      if ((record.totalLamports === undefined) === (record.totalRaw === undefined)) {
        throw new Error('Give exactly one of totalLamports and totalRaw')
      }
      return {
        taskSequence: readTaskSequence(record),
        totalRaw: readUnsignedDecimal(
          record.totalRaw ?? record.totalLamports,
          'totalRaw',
          10n ** 21n
        ),
        lamportsOnly: record.totalLamports !== undefined,
        spreadMs:
          record.spreadMs === undefined
            ? 0
            : readSafeInteger(record.spreadMs, 'spreadMs', MAX_SPREAD_MS)
      }
    })
    const funding = this.requireFunding()
    const task = await this.findTask(context.scope, input.taskSequence)
    const chain = taskChain(task)
    if (chain === 'bsc' && input.lamportsOnly) invalidParams('Fund a BSC task with totalRaw.')
    if (chain === 'solana' && BigInt(input.totalRaw) > 10n ** 15n) {
      invalidParams('Invalid noir_fundTaskFromShield params.')
    }
    const minimum = chain === 'bsc' ? MIN_FUNDING_WEI_PER_LEG : MIN_FUNDING_LAMPORTS_PER_LEG
    if (BigInt(input.totalRaw) < minimum * BigInt(task.legs.length)) {
      invalidParams(
        chain === 'bsc'
          ? 'Each task address needs at least 0.002 BNB.'
          : 'Each task address needs at least 0.005 SOL.'
      )
    }
    const review = await funding
      .createReview({
        taskSequence: task.taskSequence,
        legCount: task.legs.length,
        principal: chain === 'bsc' ? 'bnb' : 'sol',
        totalRaw: input.totalRaw,
        release:
          input.spreadMs > 0
            ? { mode: 'spread', windowMs: input.spreadMs }
            : { mode: 'immediate', windowMs: 0 },
        slippageBps: FUNDING_SLIPPAGE_BPS
      })
      .catch((error: unknown) => {
        if (error instanceof TaskAddressesUsedError) {
          throw new Caip25ProviderError(4100, error.message)
        }
        throw error
      })
    const loop = review.loop
    const pauseAfterMs = await this.options.readPauseAfterMs?.()
    const approved = await this.options.approveFunding(origin, {
      phase: 'fund',
      taskSequence: task.taskSequence,
      scene: task.scene,
      chainName: chain === 'bsc' ? BSC_CHAIN_NAME : context.solanaChainName,
      symbol: loop.principal.symbol,
      decimals: loop.principal.decimals,
      totalRaw: loop.legs
        .reduce(
          (sum, leg) =>
            sum + BigInt(leg.deliveries.find(item => item.kind === 'principal')!.amountRaw),
          0n
        )
        .toString(),
      ...(input.spreadMs > 0 ? { spreadMs: input.spreadMs } : {}),
      ...(pauseAfterMs === undefined ? {} : { pauseAfterMs }),
      approveBy: Math.min(loop.reviewExpiresAt, this.now() + APPROVAL_WINDOW_TIMEOUT_MS),
      legs: Object.freeze(
        loop.legs.map(leg =>
          Object.freeze({
            legIndex: leg.legIndex,
            address: leg.address,
            amountRaw: leg.deliveries.find(item => item.kind === 'principal')!.amountRaw
          })
        )
      )
    })
    if (!approved) {
      await funding.discard(loop.loopId).catch(() => {})
      throw new Caip25ProviderError(4001, 'User rejected funding the task from Shield.')
    }
    return publicFunding(await funding.approve(loop.loopId, loop.reviewFingerprint))
  }

  private async swapOnTask(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_swapOnTask params', record => {
      assertExactKeys(
        record,
        ['taskSequence', 'legIndex', 'side', 'mint', 'amountRaw', 'slippageBps'],
        [],
        'params'
      )
      const slippageBps = readSafeInteger(record.slippageBps, 'slippageBps', MAX_TRADE_SLIPPAGE_BPS)
      if (slippageBps < 1) throw new Error('slippageBps is too small')
      const amountRaw = readUnsignedDecimal(record.amountRaw, 'amountRaw')
      if (amountRaw === '0') throw new Error('amountRaw must be positive')
      const mint = readString(record.mint, 'mint', 44)
      return {
        taskSequence: readTaskSequence(record),
        legIndex: readSafeInteger(record.legIndex, 'legIndex', MAX_TASK_PEA_LEGS - 1),
        side: readLiteral(record.side, ['buy', 'sell'] as const, 'side'),
        mint,
        amountRaw,
        slippageBps
      }
    })
    const funding = this.requireFunding()
    const chain = taskChain(await this.findTask(context.scope, input.taskSequence))
    // Token addresses and amounts take the chain's own form: base58 and u64 on Solana, 0x hex
    // contracts and 18-decimal amounts on BSC.
    if (chain === 'bsc') {
      if (!/^0x[0-9a-fA-F]{40}$/.test(input.mint)) invalidParams('Invalid noir_swapOnTask params.')
      input.mint = input.mint.toLowerCase()
    } else {
      try {
        input.mint = parseSolanaPublicKey(input.mint)
      } catch {
        invalidParams('Invalid noir_swapOnTask params.')
      }
      if (BigInt(input.amountRaw) >= 2n ** 64n) invalidParams('Invalid noir_swapOnTask params.')
    }
    try {
      await this.options.tasks.reserveTrade(context.scope, input.taskSequence, {
        origin,
        now: this.now(),
        legIndex: input.legIndex,
        mint: input.mint,
        nativeIn: input.side === 'buy' ? input.amountRaw : '0'
      })
    } catch (error) {
      if (error instanceof TaskPeaTradeDeniedError) {
        throw new Caip25ProviderError(4100, error.message)
      }
      throw error
    }
    const result = await funding
      .trade({
        taskSequence: input.taskSequence,
        legIndex: input.legIndex,
        inputMint: input.side === 'buy' ? null : input.mint,
        outputMint: input.side === 'buy' ? input.mint : null,
        amountIn: input.amountRaw,
        slippageBps: input.slippageBps
      })
      .catch((error: unknown) => {
        // Why the wallet would not trade reaches the page in the wallet's own words; any other
        // failure keeps the generic answer.
        if (error instanceof EvmTradeRefusedError) {
          throw new Caip25ProviderError(4100, error.message)
        }
        throw error
      })
    return Object.freeze({ taskSequence: input.taskSequence, legIndex: input.legIndex, ...result })
  }

  private async returnToShield(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_returnTaskToShield params', record => {
      assertExactKeys(record, ['taskSequence'], ['legIndexes', 'sellTokens'], 'params')
      return {
        taskSequence: readTaskSequence(record),
        legIndexes: record.legIndexes === undefined ? null : readLegIndexes(record.legIndexes),
        sellTokens: record.sellTokens === undefined ? [] : readSellTokens(record.sellTokens)
      }
    })
    const funding = this.requireFunding()
    const task = await this.findTask(context.scope, input.taskSequence)
    const view = await funding.viewTaskLoop(context.scope, task.taskSequence)
    const loop = view?.loop
    if (loop && input.sellTokens.length > 0 && taskFundingFamily(loop) !== 'evm') {
      invalidParams('Only a BSC task sells named tokens back.')
    }
    if (input.legIndexes && view && loop) {
      return this.returnLegs(origin, context, task, view, input.legIndexes, input.sellTokens)
    }
    if (!view || !loop || loop.stage !== 'funding') {
      invalidParams('The task is not funded from Shield.')
    }
    // Already ending: the wallet returns it once what is in flight lands.
    if (loop.endRequestedAt !== undefined) return publicFunding(view)
    const returning = loop.legs.filter(leg => leg.unwind.state === 'idle')
    const held = await this.heldTokens(funding, loop, returning, input.sellTokens)
    const approved = await this.options.approveFunding(origin, {
      phase: 'return',
      taskSequence: task.taskSequence,
      scene: task.scene,
      chainName: taskFundingFamily(loop) === 'evm' ? BSC_CHAIN_NAME : context.solanaChainName,
      symbol: loop.principal.symbol,
      decimals: loop.principal.decimals,
      legs: Object.freeze(
        returning.map(leg => Object.freeze({ legIndex: leg.legIndex, address: leg.address }))
      ),
      ...soldTokens(loop, input.sellTokens, held)
    })
    if (!approved)
      throw new Caip25ProviderError(4001, 'User rejected returning the task to Shield.')
    return publicFunding(await funding.endTask(loop.loopId, input.sellTokens))
  }

  /**
   * Continues a paused task. The funding window opens, listing only the funding still to leave
   * Shield, when there is any; continuing moves nothing else out of Shield.
   */
  private async continueTask(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_continueTask params', record => {
      assertExactKeys(record, ['taskSequence'], [], 'params')
      return { taskSequence: readTaskSequence(record) }
    })
    const funding = this.requireFunding()
    const task = await this.findTask(context.scope, input.taskSequence)
    const loop = (await funding.viewTaskLoop(context.scope, task.taskSequence))?.loop
    if (!loop || loop.stage !== 'funding') invalidParams('The task is not funded from Shield.')
    if (!loop.pause) throw new Caip25ProviderError(4100, 'This task is not paused.')
    const leaving = loop.legs.flatMap(leg => {
      const principal = principalInShield(leg)
      return principal ? [{ leg, amountRaw: principal.amountRaw }] : []
    })
    if (leaving.length > 0) {
      const pauseAfterMs = await this.options.readPauseAfterMs?.()
      const approved = await this.options.approveFunding(origin, {
        phase: 'fund',
        resume: true,
        taskSequence: task.taskSequence,
        scene: task.scene,
        chainName: taskFundingFamily(loop) === 'evm' ? BSC_CHAIN_NAME : context.solanaChainName,
        symbol: loop.principal.symbol,
        decimals: loop.principal.decimals,
        totalRaw: leaving.reduce((sum, item) => sum + BigInt(item.amountRaw), 0n).toString(),
        ...(loop.release.mode === 'spread' ? { spreadMs: loop.release.windowMs } : {}),
        ...(pauseAfterMs === undefined ? {} : { pauseAfterMs }),
        legs: Object.freeze(
          leaving.map(({ leg, amountRaw }) =>
            Object.freeze({ legIndex: leg.legIndex, address: leg.address, amountRaw })
          )
        )
      })
      if (!approved) throw new Caip25ProviderError(4001, 'User rejected continuing the task.')
    }
    return publicFunding(await funding.continueTask(loop.loopId))
  }

  /**
   * Returns some task addresses while the others keep trading; returning one whose return stopped
   * tries it again. Only starting a return asks the user.
   */
  private async returnLegs(
    origin: string,
    context: WorkbenchTaskContext,
    task: TaskPeaTask,
    view: TaskFundingLoopView,
    legIndexes: readonly number[],
    sellTokens: readonly string[]
  ) {
    const funding = this.requireFunding()
    const loop = view.loop
    if (loop.stage !== 'funding' && loop.stage !== 'unwinding') {
      invalidParams('The task is not funded from Shield.')
    }
    const legs = legIndexes.map(legIndex => loop.legs.find(leg => leg.legIndex === legIndex))
    if (legs.some(leg => !leg)) invalidParams('Invalid noir_returnTaskToShield params.')
    for (const leg of legs as TaskFundingLoop['legs']) {
      const busy = leg.pending || leg.deliveries.some(delivery => delivery.state === 'submitted')
      if (leg.unwind.state === 'idle' && busy) {
        throw new Caip25ProviderError(
          4100,
          `Task address ${leg.legIndex + 1} has funding or a transaction on its way. Return it once that lands.`
        )
      }
      if (leg.unwind.blockedReason === 'refunded-repeatedly') {
        throw new Caip25ProviderError(
          4100,
          `Shield refunded task address ${leg.legIndex + 1}'s deposit several times, so its money stays on it.`
        )
      }
    }
    const starting = (legs as TaskFundingLoop['legs']).filter(leg => leg.unwind.state === 'idle')
    if (starting.length > 0) {
      const held = await this.heldTokens(funding, loop, starting, sellTokens)
      const approved = await this.options.approveFunding(origin, {
        phase: 'return',
        taskSequence: task.taskSequence,
        scene: task.scene,
        chainName: taskFundingFamily(loop) === 'evm' ? BSC_CHAIN_NAME : context.solanaChainName,
        symbol: loop.principal.symbol,
        decimals: loop.principal.decimals,
        legs: Object.freeze(
          starting.map(leg => Object.freeze({ legIndex: leg.legIndex, address: leg.address }))
        ),
        ...soldTokens(loop, sellTokens, held)
      })
      if (!approved) {
        throw new Caip25ProviderError(4001, 'User rejected returning the task to Shield.')
      }
    }
    return publicFunding(await funding.returnLegs(loop.loopId, legIndexes, sellTokens))
  }

  // Which of the tokens the user named these addresses hold; nothing is read when none is named.
  private heldTokens(
    funding: WorkbenchTaskFunding,
    loop: TaskFundingLoop,
    legs: TaskFundingLoop['legs'],
    sellTokens: readonly string[]
  ): Promise<ReadonlyMap<number, readonly string[]>> {
    if (sellTokens.length === 0) return Promise.resolve(new Map())
    return funding.heldTokens(
      loop,
      legs.map(leg => leg.legIndex),
      sellTokens
    )
  }

  // A progress read: the account and its connection come from wallet metadata and the task from
  // storage, so it works while the wallet is locked and opens no window.
  private async getFunding(params: unknown, origin: string) {
    const account = await this.requireAccount()
    await this.requireConnected(origin, account.scope)
    const input = parseParams(params, 'noir_getTaskFunding params', record => {
      assertExactKeys(record, ['taskSequence'], [], 'params')
      return { taskSequence: readTaskSequence(record) }
    })
    const view = await this.requireFunding().viewTaskLoop(account.scope, input.taskSequence)
    if (!view) return null
    // Holdings of a closed task are all zero by then; skip the reads.
    const holdings = new Map<number, LegHoldings>()
    if (view.loop.stage === 'funding' || view.loop.stage === 'unwinding') {
      const funding = this.requireFunding()
      const evm = taskFundingFamily(view.loop) === 'evm'
      const read = await Promise.allSettled(
        view.loop.legs.map(async leg => {
          if (!evm) return this.options.readSolanaLegHoldings(leg.address)
          const held = await funding.legHoldings(view.loop, leg.address)
          if (!held) throw new Error('Holdings are unavailable')
          return held
        })
      )
      read.forEach((result, index) => {
        if (result.status === 'fulfilled')
          holdings.set(view.loop.legs[index].legIndex, result.value)
      })
    }
    return publicFunding(view, holdings)
  }

  /**
   * Finds the account's BSC tasks made on another device with the same recovery phrase. It needs
   * the wallet unlocked to derive their addresses, and asks for nothing else.
   */
  private async recoverTasks(params: unknown) {
    const input = parseParams(params ?? {}, 'noir_recoverTasks params', record => {
      assertExactKeys(record, [], ['fromSequence'], 'params')
      return {
        fromSequence:
          record.fromSequence === undefined
            ? 0
            : readSafeInteger(record.fromSequence, 'fromSequence', MAX_BIP32_INDEX)
      }
    })
    return this.requireFunding().recoverTasks(input.fromSequence)
  }

  // The account's tasks, read like noir_getTaskFunding: locked or not, and without a window.
  private async listTasks(params: unknown, origin: string) {
    const account = await this.requireAccount()
    await this.requireConnected(origin, account.scope)
    readNoParams(params, 'noir_listTasks params')
    const [tasks, loops] = await Promise.all([
      this.options.tasks.listTasks(account.scope),
      this.options.funding()?.taskLoops(account.scope) ?? new Map<number, TaskFundingLoop>()
    ])
    const now = this.now()
    return Object.freeze({
      tasks: Object.freeze(
        tasks
          .map(task => ({ task, loop: loops.get(task.taskSequence) ?? null }))
          .filter(({ task, loop }) => isListedTask(task, loop, now))
          .sort((left, right) => right.task.taskSequence - left.task.taskSequence)
          .map(({ task, loop }) => publicTask(task, loop, origin))
      )
    })
  }

  private async proveLanes(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_proveTaskLanes params', record => {
      assertExactKeys(record, ['taskSequence', 'challenge'], [], 'params')
      return {
        taskSequence: readTaskSequence(record),
        challenge: readString(record.challenge, 'challenge', 200)
      }
    })
    try {
      const proof = await this.options.signing.signRelayLaneProof({
        origin,
        scope: context.scope,
        taskSequence: input.taskSequence,
        chainId: context.solanaChainId,
        challenge: input.challenge
      })
      return Object.freeze({ taskSequence: input.taskSequence, ...proof })
    } catch (error) {
      if (error instanceof TaskPeaNotAuthorizedError) {
        throw new Caip25ProviderError(4100, error.message)
      }
      if (error instanceof Error && error.message === 'Relay challenge is malformed') {
        invalidParams('Invalid noir_proveTaskLanes params.')
      }
      throw error
    }
  }

  private async provision(params: unknown, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_provisionPeaBatch params', record => {
      assertExactKeys(record, ['scene', 'legs'], [], 'params')
      const legFamilies = readArray(
        record.legs,
        'legs',
        (family, index) => readLiteral(family, TASK_PEA_LEG_FAMILIES, `legs[${index}]`),
        MAX_TASK_PEA_LEGS
      )
      if (legFamilies.length === 0) throw new Error('legs must not be empty')
      return { scene: readLiteral(record.scene, TASK_PEA_SCENES, 'scene'), legFamilies }
    })
    if (this.options.solanaTasksEnabled === false && input.legFamilies.includes('solana')) {
      invalidParams('This wallet build creates BSC task addresses only.')
    }
    const task = await (this.options.funding() ?? this.options.tasks).createTask({
      scope: context.scope,
      ...input
    })
    return Object.freeze({
      taskSequence: task.taskSequence,
      scene: task.scene,
      legs: Object.freeze(task.legs.map(publicLeg))
    })
  }

  private async authorize(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_authorizeWorkflowTask params', record => {
      assertExactKeys(record, ['taskSequence', 'durationMs'], ['solana', 'bsc'], 'params')
      if ((record.solana === undefined) === (record.bsc === undefined)) {
        throw new Error('Give exactly one of solana and bsc')
      }
      // The chain comes from the wallet, so a page cannot aim the grant at another network.
      let policy:
        | Readonly<{ solana: ReturnType<typeof parseTaskPeaSolanaPolicy> }>
        | Readonly<{ evm: ReturnType<typeof parseTaskPeaEvmPolicy> }>
      if (record.solana !== undefined) {
        const solana = readRecord(record.solana, 'solana')
        assertExactKeys(
          solana,
          ['destinations', 'lamportsCap', 'tokenCaps', 'maxPriorityFeeLamports'],
          [],
          'solana'
        )
        policy = {
          solana: parseTaskPeaSolanaPolicy({ ...solana, chainId: context.solanaChainId })
        }
      } else {
        const bsc = readRecord(record.bsc, 'bsc')
        assertExactKeys(bsc, ['tokens', 'weiCap'], [], 'bsc')
        policy = { evm: parseTaskPeaEvmPolicy({ ...bsc, chainId: BSC_CHAIN_ID }) }
      }
      const durationMs = readSafeInteger(
        record.durationMs,
        'durationMs',
        MAX_TASK_PEA_AUTHORIZATION_MS
      )
      if (durationMs < MIN_AUTHORIZATION_MS) throw new Error('durationMs is too short')
      return { taskSequence: readTaskSequence(record), durationMs, policy }
    })
    const task = await this.findTask(context.scope, input.taskSequence)
    const family = 'evm' in input.policy ? 'evm' : 'solana'
    const legs = task.legs.filter(leg => leg.family === family && leg.state !== 'retired')
    if (legs.length === 0) {
      invalidParams(`The task has no ${family === 'evm' ? 'BSC' : 'Solana'} leg to authorize.`)
    }
    const publicLegs = Object.freeze(
      legs.map(leg => Object.freeze({ legIndex: leg.legIndex, address: leg.address }))
    )
    const common = {
      taskSequence: task.taskSequence,
      scene: task.scene,
      legs: publicLegs,
      durationMs: input.durationMs
    }
    const approved = await this.options.approveAuthorization(
      origin,
      'evm' in input.policy
        ? {
            ...common,
            chain: 'bsc',
            chainName: BSC_CHAIN_NAME,
            destinations: Object.freeze([]),
            lamportsCap: input.policy.evm.weiCap,
            tokenCaps: Object.freeze(
              input.policy.evm.tokens.map(mint => Object.freeze({ mint, amountRaw: '0' }))
            ),
            maxPriorityFeeLamports: '0'
          }
        : {
            ...common,
            chain: 'solana',
            chainName: context.solanaChainName,
            destinations: input.policy.solana.destinations,
            lamportsCap: input.policy.solana.lamportsCap,
            tokenCaps: input.policy.solana.tokenCaps,
            maxPriorityFeeLamports: input.policy.solana.maxPriorityFeeLamports
          }
    )
    if (!approved) throw new Caip25ProviderError(4001, 'User rejected the task authorization.')
    // The lifetime starts when the user approves, not when the page asked.
    const authorization = createTaskPeaAuthorization({
      origin,
      now: this.now(),
      durationMs: input.durationMs,
      ...input.policy
    })
    await this.options.tasks.authorizeTask(context.scope, task.taskSequence, authorization)
    return Object.freeze({ taskSequence: task.taskSequence, expiresAt: authorization.expiresAt })
  }

  private async signTransactions(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_signTaskTransactions params', record => {
      assertExactKeys(record, ['taskSequence', 'transactions'], [], 'params')
      const transactions = readArray(
        record.transactions,
        'transactions',
        (item, index) => {
          const transaction = readRecord(item, `transactions[${index}]`)
          assertExactKeys(transaction, ['legIndex', 'transaction'], [], `transactions[${index}]`)
          return Object.freeze({
            legIndex: readSafeInteger(transaction.legIndex, 'legIndex', MAX_TASK_PEA_LEGS - 1),
            transaction: readString(
              transaction.transaction,
              'transaction',
              MAX_TRANSACTION_BASE64_LENGTH
            )
          })
        },
        MAX_TASK_PEA_LEGS
      )
      if (transactions.length === 0) throw new Error('transactions must not be empty')
      return { taskSequence: readTaskSequence(record), transactions }
    })
    // A Shield-funded task signs only through the wallet's own loop, so a page transaction can
    // never race a sweep or a trade on the same leg.
    const managed = await this.options.funding()?.findTaskLoop(context.scope, input.taskSequence)
    if (managed && managed.stage !== 'review' && managed.stage !== 'closed') {
      throw new Caip25ProviderError(
        4100,
        'This task is funded from Shield; trade with noir_swapOnTask instead.'
      )
    }
    const signed: SignedTaskPeaTransaction[] = []
    // Sequential signing keeps each spend reservation and any fallback prompt in request order.
    for (const item of input.transactions) {
      try {
        signed.push(
          await this.options.signing.signSolanaTransaction({
            origin,
            scope: context.scope,
            taskSequence: input.taskSequence,
            legIndex: item.legIndex,
            chainId: context.solanaChainId,
            transaction: item.transaction
          })
        )
      } catch (error) {
        if (error instanceof TaskPeaTransactionRejectedError) {
          throw new Caip25ProviderError(4001, error.message)
        }
        throw error
      }
    }
    return Object.freeze({ signed: Object.freeze(signed) })
  }

  private async sweepAndRetire(params: unknown, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_sweepAndRetirePeaBatch params', record => {
      assertExactKeys(record, ['taskSequence', 'legIndexes'], [], 'params')
      return {
        taskSequence: readTaskSequence(record),
        legIndexes: readLegIndexes(record.legIndexes)
      }
    })
    const task = await this.findTask(context.scope, input.taskSequence)
    if (input.legIndexes.some(legIndex => task.legs[legIndex]?.family !== 'solana')) {
      invalidParams('Only Solana legs can be swept and retired.')
    }
    const updated = await this.options.tasks.retireLegs(
      context.scope,
      input.taskSequence,
      input.legIndexes,
      leg => this.options.isSolanaLegEmpty(leg.address, context.solanaChainId)
    )
    return Object.freeze({
      taskSequence: updated.taskSequence,
      legs: Object.freeze(input.legIndexes.map(legIndex => publicLeg(updated.legs[legIndex]))),
      authorized: updated.authorization !== undefined
    })
  }

  /**
   * Exports a BSC task's private keys to a file, whatever state the task is in. The wallet's window
   * asks whether to encrypt the file and for the wallet password, and saves it there. The page
   * learns only whether it was saved.
   */
  private async exportKeys(params: unknown, origin: string, context: WorkbenchTaskContext) {
    const input = parseParams(params, 'noir_exportTaskKeys params', record => {
      assertExactKeys(record, ['taskSequence'], [], 'params')
      return { taskSequence: readTaskSequence(record) }
    })
    const task = await this.findTask(context.scope, input.taskSequence)
    if (taskChain(task) !== 'bsc') {
      throw new Caip25ProviderError(4100, 'Only a BSC task can export its keys.')
    }
    const { taskSequence, scene, legs } = task
    const exported = await this.options.approveKeyExport(
      origin,
      Object.freeze({
        taskSequence,
        scene,
        legs: Object.freeze(
          legs.map(({ legIndex, address }) => Object.freeze({ legIndex, address }))
        )
      }),
      async submission =>
        Object.freeze({
          file: await this.options.exportTaskKeys({
            scope: context.scope,
            taskSequence,
            accounts: legs.map(({ appId, address }) => ({ appId, address })),
            ...readKeyExportSubmission(submission)
          })
        })
    )
    return Object.freeze({ exported })
  }

  private async findTask(scope: TaskPeaScope, taskSequence: number): Promise<TaskPeaTask> {
    const task = (await this.options.tasks.listTasks(scope)).find(
      candidate => candidate.taskSequence === taskSequence
    )
    if (!task) invalidParams('The task does not exist for the active account.')
    return task
  }
}
