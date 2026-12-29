export interface Caip25ScopeRequest {
  chains?: readonly string[]
  accounts?: readonly string[]
  methods: readonly string[]
  notifications: readonly string[]
}

export interface Caip25CreateSessionRequest {
  scopes: Readonly<Record<string, Caip25ScopeRequest>>
  properties?: Readonly<Record<string, unknown>>
}

export interface Caip25SessionScope {
  accounts: readonly string[]
  methods: readonly string[]
  notifications: readonly string[]
  capabilities?: Readonly<Record<string, unknown>>
}

export interface Caip25Session {
  scopes: Readonly<Record<string, Caip25SessionScope>>
  properties?: Readonly<Record<string, unknown>>
}

export interface Caip27InvokeMethodRequest {
  scope: string
  request: {
    method: string
    params?: readonly unknown[] | Readonly<Record<string, unknown>>
  }
}

/**
 * Task address methods for the Noir workbench. The wallet rejects them from every other origin.
 * Until the site is connected to the active account with `noir_connect`, every method except
 * `noir_connect`, `noir_getConnection` and `noir_requestUnlock` fails with code 4100.
 */
export type NoirWorkbenchMethod =
  | 'noir_connect'
  | 'noir_getConnection'
  | 'noir_provisionPeaBatch'
  | 'noir_authorizeWorkflowTask'
  | 'noir_signTaskTransactions'
  | 'noir_sweepAndRetirePeaBatch'
  | 'noir_proveTaskLanes'
  | 'noir_fundTaskFromShield'
  | 'noir_fundTaskFromZcash'
  | 'noir_withdrawFromTask'
  | 'noir_swapOnTask'
  | 'noir_returnTaskToShield'
  | 'noir_continueTask'
  | 'noir_getTaskFunding'
  | 'noir_checkShieldFunding'
  | 'noir_openShieldDeposit'
  | 'noir_listTasks'
  | 'noir_recoverTasks'
  | 'noir_exportTaskKeys'
  | 'noir_requestUnlock'

export interface MultichainRequestArguments {
  method:
    | 'wallet_createSession'
    | 'wallet_getSession'
    | 'wallet_getTokenList'
    | 'wallet_openTokenManager'
    | 'wallet_openNetworkManager'
    | 'wallet_revokeSession'
    | 'wallet_invokeMethod'
    | NoirWorkbenchMethod
  params?: readonly unknown[] | Readonly<Record<string, unknown>>
}

/**
 * The wallet and account the site is connected to, by name only. `noir_connect` resolves with
 * it, after the user approves in the wallet when the site is not connected yet.
 */
export interface NoirWorkbenchConnected {
  status: 'connected'
  walletName: string
  accountName: string
  /**
   * How long Noir Wallet stays unlocked without use, in milliseconds; 0 when it never locks by
   * itself. Steps the wallet schedules for a task wait while it is locked.
   */
  autoLockMs?: number
  /**
   * How late a task's next scheduled step may run, in milliseconds, before Noir Wallet pauses the
   * task until the user continues it or returns it to Shield. The user sets it in the wallet.
   */
  pauseAfterMs?: number
  /** Set when Noir Wallet offers `noir_exportTaskKeys`; absent from older wallets. */
  canExportTaskKeys?: true
  /**
   * Set until `noir_recoverTasks` has searched the account's tasks from the first task number on
   * this device. A site may ask for that search once, to show batches made elsewhere.
   */
  needsBatchSearch?: true
}

/**
 * The site's connection to the active account, from `noir_getConnection`, which never opens a
 * window. `locked` says nothing about the connection; `unavailable` means the active account
 * cannot use task addresses, for example a hardware account, and `reason` says why.
 */
export type NoirWorkbenchConnection = (
  | NoirWorkbenchConnected
  | { status: 'disconnected' }
  | { status: 'locked' }
  | { status: 'unavailable'; reason: string }
) & {
  /** The version of a test build of Noir Wallet, as chrome://extensions shows it. */
  walletVersion?: string
}

export type NoirTaskScene = 'generic' | 'meme' | 'gacha' | 'perpetual'
export type NoirTaskLegFamily = 'evm' | 'solana'
export type NoirTaskLegState = 'active' | 'holding' | 'sweeping' | 'retired'

export interface NoirTaskLeg {
  legIndex: number
  family: NoirTaskLegFamily
  address: string
  state: NoirTaskLegState
}

export interface NoirProvisionPeaBatchParams {
  scene: NoirTaskScene
  /** One family per leg, at most 20 legs. */
  legs: readonly NoirTaskLegFamily[]
}

export interface NoirProvisionPeaBatchResult {
  taskSequence: number
  scene: NoirTaskScene
  legs: readonly NoirTaskLeg[]
}

/**
 * Asks the user once to let the task's Solana legs sign decodable transfers, token account
 * setup and closing, and fee settings without further prompts. The Solana network is the
 * wallet's own; amounts are raw decimal strings.
 */
export interface NoirAuthorizeWorkflowTaskParams {
  taskSequence: number
  /** At least one minute and at most one hour, counted from the user's approval. */
  durationMs: number
  /** Authorizes the task's Solana legs. Give exactly one of `solana` and `bsc`. */
  solana?: {
    /** Addresses outside the task that may receive SOL and tokens; reclaimed rent stays in the task. */
    destinations: readonly string[]
    /** SOL, in lamports, that may leave the task over the authorization, fees included. */
    lamportsCap: string
    tokenCaps: readonly { mint: string; amountRaw: string }[]
    maxPriorityFeeLamports: string
  }
  /**
   * Authorizes wallet-built trades on the task's BSC legs (BNB Smart Chain mainnet): buys of the
   * listed four.meme and Flap token contracts, paid in BNB up to `weiCap`, and sales back to BNB.
   * A task funded with `pay: 'zec'` trades tokens priced in ZEC instead: its grant names the same
   * `pay`, and buys spend bnbZEC up to `weiCap` and sell back to it.
   */
  bsc?: {
    tokens: readonly string[]
    /** What the buys may spend over the authorization, in wei of BNB or of bnbZEC (18 decimals). */
    weiCap: string
    /** The task trades in bnbZEC; it must match how the task was funded. */
    pay?: 'zec'
  }
}

export interface NoirAuthorizeWorkflowTaskResult {
  taskSequence: number
  expiresAt: number
}

export interface NoirSignTaskTransactionsParams {
  taskSequence: number
  /** Base64 Solana transactions, each signed by the named leg. */
  transactions: readonly { legIndex: number; transaction: string }[]
}

export interface NoirSignedTaskTransaction {
  legIndex: number
  signedTransaction: string
  transactionId: string
  /** `prompt` means the transaction fell outside the authorization and the user approved it. */
  approval: 'task-authorization' | 'prompt'
}

export interface NoirSignTaskTransactionsResult {
  signed: readonly NoirSignedTaskTransaction[]
}

export interface NoirSweepAndRetirePeaBatchParams {
  taskSequence: number
  legIndexes: readonly number[]
}

/** Legs still holding SOL or token accounts stay in `sweeping` instead of retiring. */
export interface NoirSweepAndRetirePeaBatchResult {
  taskSequence: number
  legs: readonly NoirTaskLeg[]
  authorized: boolean
}

/**
 * Proves to the Noir privacy relay that the task's live Solana legs belong to one session. The
 * site must hold a current task authorization; the relay issues the challenge.
 */
export interface NoirProveTaskLanesParams {
  taskSequence: number
  challenge: string
}

/** One base58 ed25519 signature per lane, in lane order, over the relay's session text. */
export interface NoirProveTaskLanesResult {
  taskSequence: number
  lanes: readonly string[]
  signatures: readonly string[]
}

/**
 * Sends SOL from the user's Shield balance to every Solana leg of the task, a different amount
 * each, after one approval in the wallet. Mainnet builds only; each leg needs at least 0.005 SOL.
 */
export interface NoirFundTaskFromShieldParams {
  taskSequence: number
  /** Lamports leaving Shield in total, split unevenly across the legs (Solana tasks). */
  totalLamports?: string
  /**
   * The total in the native coin's smallest unit: lamports for a Solana task, wei of BNB for a
   * task whose legs are all EVM, which the wallet funds on BSC. Give exactly one of the two.
   */
  totalRaw?: string
  /**
   * Spreads the deliveries over this window instead of sending them at once; at most 50 minutes.
   * Each leg's funding also leaves Shield only after the previous leg's has arrived, so funding
   * many legs can take longer than the window.
   */
  spreadMs?: number
  /**
   * A BSC task that trades tokens priced in ZEC. Funding still leaves Shield as BNB; once it
   * arrives, each address swaps it into bnbZEC on PancakeSwap V3, keeping a little BNB for gas,
   * and approves the contracts it trades bnbZEC with. It swaps back to BNB before it returns.
   */
  pay?: 'zec'
  /**
   * A BSC task Shield funds from its ZEC instead of its BNB. `totalRaw` is then zatoshi (8
   * decimals), at least 0.002 ZEC per address. Shield swaps it into BNB through NEAR Intents on the
   * way, so each address still receives BNB, and the return lands back in Shield as ZEC.
   */
  source?: 'zec'
  /**
   * Also authorizes trading on the BSC task, in the same wallet window as the funding, so the user
   * confirms once. The grant is the one `noir_authorizeWorkflowTask` makes with `bsc`, and its
   * `pay` is the funding's. `weiCap` defaults to all of the funding: the BNB it lands, or, for a
   * task Shield funds from ZEC to trade in bnbZEC, the ZEC it sends. A task funded from Shield BNB
   * to trade in bnbZEC must name `weiCap`. The answer's `authorization` says when the grant ends.
   */
  authorize?: {
    /** At least one minute and at most one hour, counted from the user's approval. */
    durationMs: number
    tokens: readonly string[]
    /** In wei of BNB, or of bnbZEC under `pay` (18 decimals). */
    weiCap?: string
  }
}

/**
 * Swaps on a Shield-funded leg through Jupiter. The wallet quotes, builds, checks, signs and
 * broadcasts; the mint must be listed in the task authorization's token caps, and SOL spent on
 * buys counts against its SOL cap. Slippage is at most 500 bps.
 */
export interface NoirSwapOnTaskParams {
  taskSequence: number
  /**
   * The task address to trade on; required for a Solana task. Left out on BSC, the wallet picks
   * one: a sale goes to the address holding the most of the token, a buy to the one holding the
   * most of what it spends. The answer's `legIndex` says which.
   */
  legIndex?: number
  side: 'buy' | 'sell'
  mint: string
  /**
   * Native coin to spend when buying (lamports, or wei on BSC; wei of bnbZEC on a task that trades
   * in ZEC); raw token units to sell when selling. On BSC, `mint` is the token contract, and a sale
   * is paid in what the token is priced in.
   */
  amountRaw: string
  slippageBps: number
}

export interface NoirSwapOnTaskResult {
  taskSequence: number
  legIndex: number
  signature: string
  outAmount: string
  minAmountOut: string
  router: string
  /**
   * BSC sales: the leg first had to let the trading contract take this token, and `signature`
   * is that approval. Ask for the sale again once it confirms.
   */
  approval?: true
}

export interface NoirTaskFundingLeg {
  legIndex: number
  address: string
  /** In the task's coin; for a task funded from Shield ZEC, the BNB its quote expects to land. */
  plannedRaw: string
  /** A task funded from Shield ZEC: the ZEC leaving Shield for this address. */
  sourceRaw?: string
  /**
   * `cancelled`: it never left Shield, because the task ended or this address returned first.
   * `none`: a task Noir Wallet found on chain, funded before this device knew of it.
   */
  delivery: 'planned' | 'submitted' | 'arrived' | 'refunded' | 'cancelled' | 'none'
  receivedRaw: string | null
  fundingTransaction: string | null
  /** When the wallet releases this leg's funding from Shield (ms since epoch); absent from older wallets. */
  releaseAt?: number
  /** When the funding left Shield, and when it landed on this leg; absent until then. */
  submittedAt?: number
  arrivedAt?: number
  /** `sentAt`: when the wallet sent it; absent from older wallets. */
  pending: { kind: string; signature: string; sentAt?: number } | null
  transactions: readonly {
    kind: 'work-swap' | 'trade' | 'swap-back' | 'close' | 'sweep' | 'approve' | 'zec-swap'
    signature: string
    outcome: 'confirmed' | 'failed' | 'expired'
    feeLamports: string
    /** When the wallet recorded the outcome (ms since epoch); absent from older wallets. */
    at?: number
  }[]
  /** A task that trades in ZEC: whether this address has swapped into bnbZEC and can trade. */
  zecReady?: boolean
  /** What the leg holds now, read by the wallet; absent once the task closed or if the read failed. */
  holdings?: {
    /** The native coin: lamports, or wei of BNB on BSC. */
    lamports: string
    tokens: readonly { mint: string; amountRaw: string; decimals: number }[]
  }
  unwind: 'idle' | 'active' | 'depositing' | 'swept' | 'retired' | 'blocked'
  /**
   * `noir_withdrawFromTask` is moving this address's trading coin to Shield. It does not trade
   * until then, and afterwards `unwind` is `idle` again.
   */
  withdrawing?: true
  /**
   * Funding added from the Zcash account after the first, oldest first. `sourceRaw` is the ZEC
   * sent, `plannedRaw` the BNB its quote expects, and `receivedRaw` the BNB that arrived.
   * A `failed` top-up came back to the Zcash account.
   */
  topUps?: readonly {
    sourceRaw: string
    plannedRaw: string
    sentAt: number
    state: 'sent' | 'arrived' | 'failed'
    receivedRaw: string | null
    fundingTransaction: string | null
  }[]
  blockedReason?: string
  /**
   * Credited back to Shield from this leg so far. For a task funded from Shield ZEC, the BNB that
   * settled into Shield, and `sourceReturnedRaw` the ZEC it became.
   */
  returnedRaw: string
  sourceReturnedRaw?: string
  /**
   * The latest finished `noir_withdrawFromTask` of this address that credited Shield: its sweep's
   * transaction, amounts as in `returnedRaw` and `sourceReturnedRaw`, and when the wallet saw it
   * settle (ms since epoch). It stays while the address trades on; absent before the first one and
   * from older wallets.
   */
  lastWithdrawal?: {
    signature: string
    returnedRaw: string
    sourceReturnedRaw?: string
    settledAt: number
  }
  /** SOL that has left this leg for Shield but is not credited there yet; absent from older wallets. */
  toShieldRaw?: string
  /** When this leg starts or resumes its return to Shield, while that is still ahead (ms since epoch). */
  returnAfter?: number
}

/**
 * Where a task stands, which says what the user may do with it:
 * - `created`: not funded yet.
 * - `funding`: funding is still leaving Shield or landing. It can be ended and returned.
 * - `ready`: every address's funding arrived or stayed in Shield. Trade, or end and return.
 * - `paused`: a scheduled step ran late; nothing new happens until the user chooses to end and
 *   return it, or to continue it.
 * - `ending`: ended; the return starts once nothing is in flight.
 * - `returning`: the addresses are going back to Shield.
 * - `blocked`: an address's return stopped; returning that address again retries it.
 * - `done`: every address is back in Shield and retired.
 */
export type NoirTaskStatus =
  | 'created'
  | 'funding'
  | 'ready'
  | 'paused'
  | 'ending'
  | 'returning'
  | 'blocked'
  | 'done'

/** Progress of a Shield-funded task, from funding through return; null before any funding. */
export interface NoirTaskFunding {
  taskSequence: number
  /** Where the task's legs live; absent from older wallets, which fund only Solana. */
  chain?: 'solana' | 'bsc'
  stage: 'review' | 'funding' | 'unwinding' | 'closed'
  /** Absent from older wallets. */
  status?: NoirTaskStatus
  /** While paused: when Noir Wallet paused the task, and when the step that ran late was due. */
  pause?: { since: number; missedAt: number }
  /**
   * When Noir Wallet found the task on chain from its recovery phrase, as one made on another
   * device. It starts paused, with `pause.missedAt` equal to this time: nothing ran late.
   */
  recoveredAt?: number
  /** When the return to Shield started, from this page or from the wallet itself. */
  returnStartedAt?: number
  symbol: string
  decimals: number
  /** The task trades in bnbZEC; `symbol` and the amounts stay BNB, which funding and returns move. */
  pay?: 'zec'
  /** Funded from Shield ZEC, which the return goes back to; `sourceRaw` amounts are in it. */
  source?: { symbol: string; decimals: number }
  /** Funded from the Zcash account with `noir_fundTaskFromZcash`; it still returns to Shield. */
  from?: 'zcash'
  /** Only in the answer to a funding request that authorized trading: when the grant ends. */
  authorization?: { expiresAt: number }
  legs: readonly NoirTaskFundingLeg[]
  friction?: {
    fundedRaw: string
    returnedRaw: string
    networkFeesRaw: string
    roundTripBps: number
  }
  /** The last problem the wallet met while advancing the task. */
  notice?: string
}

/**
 * A task of the connected account, from `noir_listTasks`: every live task, and tasks created or
 * returned to Shield in the last 7 days.
 */
export interface NoirWalletTask {
  taskSequence: number
  chain: 'solana' | 'bsc'
  scene: NoirTaskScene
  createdAt: number
  legs: readonly NoirTaskLeg[]
  status: NoirTaskStatus
  /** While paused: when Noir Wallet paused the task, and when the step that ran late was due. */
  pause?: { since: number; missedAt: number }
  /** When Noir Wallet found the task on chain, as one made on another device; see NoirTaskFunding. */
  recoveredAt?: number
  /** What Noir Wallet approved to leave Shield for the task, in the native coin's smallest unit. */
  plannedRaw?: string
  /**
   * This site's trading permission for the task, while it has one. `tokens` are what it may buy;
   * `limitRaw` is the native coin the permission lets it spend, in the coin's smallest unit, and
   * `spentRaw` how much of that is spent. Earlier wallets leave the two amounts out.
   */
  authorization?: {
    expiresAt: number
    tokens: readonly string[]
    limitRaw?: string
    spentRaw?: string
  }
}

/** `noir_listTasks` never opens a window, and answers while Noir Wallet is locked. */
export interface NoirListTasksResult {
  tasks: readonly NoirWalletTask[]
}

/**
 * `noir_recoverTasks` finds the connected account's BSC tasks on chain from its recovery phrase, as
 * a wallet restored on a new device must. It reads task numbers from `fromSequence` (0 by default)
 * until 20 in a row show nothing. Tasks whose addresses still hold BNB are stored paused, and the
 * account's next task number moves past every task number in use. It opens the unlock window when
 * Noir Wallet is locked, and no other window. A failed read stores nothing.
 */
export interface NoirRecoverTasksParams {
  fromSequence?: number
}

export interface NoirRecoverTasksResult {
  scannedFrom: number
  /** The last task number read; search further from the one after it. */
  scannedThrough: number
  /** Task numbers this search stored; tasks found before are not listed again. */
  found: readonly number[]
  /** The task number the account's next batch gets. */
  nextSequence: number
}

export interface NoirTaskSequenceParams {
  taskSequence: number
}

/**
 * `noir_exportTaskKeys` saves a BSC task's private keys to a file, whatever state the task is in.
 * Noir Wallet's window shows the addresses, asks whether to encrypt the file and for the wallet
 * password, and saves the file on the user's device. The site never gets a key: it learns whether
 * the file was saved before the window closed. A Solana task is refused with code 4100.
 */
export interface NoirExportTaskKeysResult {
  exported: boolean
}

/**
 * `noir_checkShieldFunding` with `{ taskSequence, totalRaw, source? }`: whether Shield holds what
 * funding a BSC task with `totalRaw` would take, in BNB, or in ZEC with `source: 'zec'`. It never opens a window and names no amount: neither the
 * balance nor how much is missing. `unknown` while the wallet is locked, for a Solana task, or when
 * Shield cannot be read without signing. `noir_openShieldDeposit` opens the wallet's Shield deposit page
 * for BNB and resolves with `{ opened: true }`.
 */
export type NoirCheckShieldFundingResult = { status: 'enough' | 'short' | 'unknown' }

/**
 * `noir_fundTaskFromZcash`: pays a BSC task from the active account's shielded ZEC, in one wallet
 * window. NEAR Intents swaps the ZEC into BNB sent straight to the task address; under `pay` the
 * address then swaps it into bnbZEC. The return still goes to Shield, as ZEC.
 *
 * - A task with no funding yet must have exactly one address.
 * - A task already funded is topped up: more of the same coin to the address `legIndex` names, or
 *   to its only address. `pay` must then match the task's.
 * - A swap NEAR Intents cannot complete refunds the ZEC to the Zcash account; nothing is sent
 *   again. The answer is the task's funding; its `from` is `zcash`.
 */
export interface NoirFundTaskFromZcashParams {
  taskSequence: number
  /** Zatoshi leaving the Zcash account, at least 0.002 ZEC; the Zcash network fee is extra. */
  amountRaw: string
  legIndex?: number
  pay?: 'zec'
  /** As in `noir_fundTaskFromShield`; `weiCap` defaults to all the funding, top-ups included. */
  authorize?: NoirFundTaskFromShieldParams['authorize']
}

/**
 * `noir_withdrawFromTask`: moves a funded BSC task's BNB, or bnbZEC, back into Shield and keeps
 * the addresses. The tokens they bought stay, with a little BNB for the gas to sell them. Without
 * `legIndexes` every address that is not returning withdraws. Each address must be free: no
 * funding, top-up or transaction on its way. Ending the task during a withdrawal makes it a full
 * return.
 */
export interface NoirWithdrawFromTaskParams {
  taskSequence: number
  legIndexes?: readonly number[]
}

/**
 * `noir_returnTaskToShield`. Without `legIndexes` it ends the task: funding still in Shield is
 * cancelled, and the addresses return once nothing is in flight. With `legIndexes`, only those
 * addresses return while the others keep trading, and naming one whose return stopped retries it.
 */
export interface NoirReturnTaskToShieldParams {
  taskSequence: number
  legIndexes?: readonly number[]
  /**
   * BSC token contracts to sell back to BNB before the BNB returns, at most 16. The chain cannot
   * list what an address bought, so name the tokens a task found on chain holds. Noir Wallet reads
   * each with balanceOf and sells only those an address holds.
   */
  sellTokens?: readonly string[]
}

export type MultichainProviderListener = (session: Caip25Session) => void

export interface WalletTokenMetadata {
  readonly assetId: string
  readonly chainId: string
  readonly contractAddress: string | null
  readonly symbol: string
  readonly decimals: number
  readonly enabled: boolean
}

export interface MultichainProvider {
  request<T = unknown>(args: MultichainRequestArguments): Promise<T>
  createSession(params: Caip25CreateSessionRequest): Promise<Caip25Session>
  getSession(): Promise<Caip25Session | null>
  getTokenList(): Promise<readonly WalletTokenMetadata[]>
  openTokenManager(): Promise<null>
  openNetworkManager(): Promise<null>
  invokeMethod<T = unknown>(params: Caip27InvokeMethodRequest): Promise<T>
  revokeSession(): Promise<null>
  on(event: 'wallet_sessionChanged', handler: MultichainProviderListener): MultichainProvider
  removeListener(
    event: 'wallet_sessionChanged',
    handler: MultichainProviderListener
  ): MultichainProvider
}
