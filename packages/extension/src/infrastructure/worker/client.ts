/**
 * Zcash Worker Client
 *
 * Handles communication with Zcash Web Worker via Offscreen Document.
 * Provides a Promise-based API for all Worker operations.
 *
 * Architecture:
 * - All Extension contexts (Background/Popup/Windows) forward RPC to Offscreen
 * - Offscreen Document hosts the single Worker instance
 * - Worker runs WASM for cryptographic operations
 *
 * WASM Initialization Strategy:
 * - Trigger silent background initialization on first instance access (non-blocking)
 * - Internal methods await initialization before execution
 * - No manual initialize() call required by the consumer
 */

import type {
  RPCSchema,
  RPCRequest,
  RPCResponse,
  RPCMethod,
  BonsaiDiscovery,
  BonsaiDiscoveryCheckpoint,
  JournalReplayOptions,
  JournalSyncBatchResult,
  SyncOwner,
  WalletSnapshotOptions,
  WalletSummaryOptions,
  VotingMethod,
  ZcashTransactionContext
} from '@/core/worker/types'
import type { Network } from '@/types'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/lib/runtime-network'
import { DedupPromise, ReadyFlag, TimeoutError, waitForSharedPromise } from '@/lib/async-utils'
import { WALLET_CONFIG } from '@/config/wallet'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import {
  TRANSPORT_TUNNEL_CLOSE_OFFSCREEN_MESSAGE,
  TRANSPORT_TUNNEL_PREWARM_OFFSCREEN_MESSAGE
} from '@/core/transport/protocol'
import {
  TRANSPORT_PRIVATE_FETCH_OFFSCREEN_MESSAGE,
  sendTransportRelayMessage,
  type TransportRelayRequest,
  type TransportRelayResponse
} from '@/infrastructure/transport/private-fetch-relay'
import { isRetryableWalletRpcError, isWalletDirtyError } from '@/core/zcash/wallet-rpc-errors'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { decodeWorkerRpcError, type WorkerRpcErrorResponse } from '@/core/worker/rpc-errors'
import { readZeroIndexerOptionsForWorker } from '@/infrastructure/chains/zero-indexer-preferences'
import type { ZeroIndexerOptions } from '@/core/zcash/zero-indexer'
import { saveWalletDb } from '@/lib/indexed-db'

const { LIGHT, MEDIUM, WASM_HEAVY, TRANSACTION } = WALLET_CONFIG.SYNC.RPC_TIMEOUT_MS
const syncOwner: SyncOwner = {
  ownerId: crypto.randomUUID(),
  ownerStartedAt: performance.timeOrigin
}

// Worker instance singleton
let worker: Worker | null = null
type WorkerCreatedListener = (worker: Worker) => () => void
let workerCreatedListener: WorkerCreatedListener | null = null
let workerCleanup: (() => void) | undefined
let messageId = 0
const pendingRequests = new Map<
  string,
  {
    resolve: (val: any) => void
    reject: (err: Error) => void
    timedOut?: boolean
    onLateResult?: (response: RPCResponse<RPCMethod>) => void
  }
>()

export interface LateTransactionResult {
  method: 'transaction.send' | 'transaction.oneclick_shield'
  walletId: string
  transactionContext?: ZcashTransactionContext
  response: RPCResponse<RPCMethod>
}

function isTransactionMutation(method: string): method is LateTransactionResult['method'] {
  return method === 'transaction.send' || method === 'transaction.oneclick_shield'
}

// Detect environment: Extension contexts only
function detectEnvironment(): 'extension' | 'offscreen' {
  // Check if running in Offscreen Document
  const url = location.href
  if (url.includes('/offscreen/') || url.includes('offscreen.html')) {
    return 'offscreen'
  }
  return 'extension'
}

// Offscreen creation state (module-level singleton)
let creatingOffscreen: Promise<void> | null = null
let offscreenReady: Promise<void> | null = null

// Wait for Offscreen ready signal
function waitForOffscreenReady(): Promise<void> {
  if (offscreenReady) return offscreenReady

  offscreenReady = new Promise(resolve => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const finish = (timedOut: boolean) => {
      if (settled) return
      settled = true
      if (timeout) clearTimeout(timeout)
      chrome.runtime.onMessage.removeListener(listener)
      if (timedOut) {
        console.warn('[ZcashWorkerClient] Offscreen ready timeout, proceeding anyway')
      } else {
        console.log('[ZcashWorkerClient] Offscreen is ready')
      }
      resolve()
    }
    const listener = (message: any, sender: chrome.runtime.MessageSender) => {
      if (
        message.type === 'OFFSCREEN_READY' &&
        getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'offscreen-document'
      ) {
        finish(false)
      }
    }
    chrome.runtime.onMessage.addListener(listener)

    // Timeout fallback
    timeout = setTimeout(() => finish(true), 3000)
  })

  return offscreenReady
}

// RPC timeout settings (in milliseconds)
const RPC_TIMEOUTS: Record<string, number> = {
  init: WASM_HEAVY,
  'wallet.replayJournalEntries': WASM_HEAVY,
  'wallet.prepareSyncBatchWithJournal': WASM_HEAVY,
  'wallet.prepareSyncBatch': WASM_HEAVY,
  'wallet.interruptSyncBatch': LIGHT,
  'wallet.processTransparentHistory': WASM_HEAVY,
  'wallet.cancelTransparentHistory': LIGHT,
  'credential.cancelBonsaiReceiveAddresses': LIGHT,
  'wallet.syncSessionSetup': WASM_HEAVY,
  'wallet.syncNextBatch': WASM_HEAVY,
  'wallet.dbToBytes': WASM_HEAVY,
  'wallet.persistDb': WASM_HEAVY,
  'wallet.commitSyncCheckpoint': WASM_HEAVY,
  'wallet.getWalletSummary': LIGHT,
  'wallet.getAccountIds': LIGHT,
  'wallet.getLatestBlock': LIGHT,
  'wallet.getAccountHdIndex': LIGHT,
  'credential.quoteBonsaiTransfer': LIGHT,
  'wallet.beginSyncSession': LIGHT,
  'wallet.endSyncSession': LIGHT,
  'wallet.markDirty': LIGHT,
  'wallet.reload': WALLET_CONFIG.SYNC.RELOAD_TIMEOUT_MS,
  'wallet.reconcile': WASM_HEAVY,
  'worker.recreate': WASM_HEAVY,
  'compatibility.migrate': MEDIUM,
  'wallet.getBalance': LIGHT,
  'voting.discoverRounds': MEDIUM,
  'voting.checkEligibility': WASM_HEAVY,
  'voting.roundStatus': LIGHT,
  'voting.prepareRound': WASM_HEAVY,
  'voting.roundProposals': MEDIUM,
  'voting.submitDelegation': WASM_HEAVY,
  'voting.submitBallot': WASM_HEAVY,
  'voting.resumeRound': WASM_HEAVY,
  'transaction.send': TRANSACTION,
  'transaction.oneclick_shield': TRANSACTION,
  'pczt.proveSend': TRANSACTION,
  'transaction.estimateFee': LIGHT,
  'transaction.getFeeQuote': LIGHT,
  'transaction.estimateMaxTransfer': LIGHT,
  'transaction.estimateShieldFee': LIGHT,
  default: MEDIUM
}

const LIGHTWALLETD_NETWORK_METHODS = new Set([
  'wallet.getLatestBlock',
  'wallet.getBonsaiStatus',
  'wallet.getBonsaiBalance',
  'credential.getBonsaiReceiveAddresses',
  'credential.quoteBonsaiTransfer',
  'transaction.estimateFee',
  'transaction.getFeeQuote',
  'transaction.estimateMaxTransfer',
  'transaction.estimateShieldFee'
])

export function getRpcTimeout(method: string, fallbackCount = 0): number {
  const timeout = RPC_TIMEOUTS[method] || RPC_TIMEOUTS.default
  if (!fallbackCount || !LIGHTWALLETD_NETWORK_METHODS.has(method)) return timeout
  // The wallet's direct 10 s per request: one for the primary node, two for each fallback. A
  // wallet built while requests are routed allows each one longer; its caller stops waiting
  // here all the same, and the page's own bound on an estimate is shorter still.
  return Math.max(timeout, (1 + 2 * fallbackCount) * 10_000 + 5_000)
}

const WORKER_RECOVERY_ON_TIMEOUT_METHODS = new Set([
  'init',
  'wallet.dbToBytes',
  'wallet.persistDb',
  'wallet.prepareSyncBatchWithJournal',
  'wallet.prepareSyncBatch',
  'wallet.syncSessionSetup',
  'wallet.replayJournalEntries',
  'wallet.syncNextBatch'
])

const WALLET_UNHEALTHY_ON_TIMEOUT_METHODS = new Set([
  'wallet.getAccountIds',
  'wallet.getWalletSummary',
  'wallet.reset'
])

const unhealthyWalletIds = new Set<string>()

export function isWalletWorkerUnhealthy(walletId: string): boolean {
  return unhealthyWalletIds.has(walletId)
}

export function clearWalletWorkerUnhealthy(walletId: string): void {
  unhealthyWalletIds.delete(walletId)
}

export function markWalletWorkerUnhealthy(walletId: string): void {
  unhealthyWalletIds.add(walletId)
}

function markWalletUnhealthyFromRpc(
  method: string,
  payload: { walletId?: string } | undefined
): void {
  if (!WALLET_UNHEALTHY_ON_TIMEOUT_METHODS.has(method)) return
  const walletId = payload?.walletId
  if (walletId) unhealthyWalletIds.add(walletId)
}

// Double-spend-safe: the offscreen only marks transaction mutations `retryable`
// in pre-broadcast guards (WALLET_DIRTY/SYNC_BUSY/STALE_WALLET_RPC). Any failure
// from the actual broadcast is returned without the retryable flag, so a retry
// here can only re-issue a send that never reached the network. Including the
// mutations lets pre-send dirty recovery finish so users never see WALLET_DIRTY.
const OFFSCREEN_RPC_RETRY_METHODS = new Set([
  'init',
  'wallet.persistDb',
  'wallet.dbToBytes',
  'wallet.reset',
  'wallet.createAccount',
  'wallet.reload',
  'transaction.send',
  'transaction.oneclick_shield'
])

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

type OffscreenRpcResponse = Partial<WorkerRpcErrorResponse> & {
  result?: unknown
  retryable?: boolean
  deferred?: boolean
}

function sendOffscreenRpcOnce(
  method: string,
  payload: any,
  timeout: number,
  transactionContext?: ZcashTransactionContext
): Promise<OffscreenRpcResponse> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      markWalletUnhealthyFromRpc(method, payload)
      reject(new TimeoutError(`Offscreen RPC timeout: ${method}`))
    }, timeout)

    const type = typeof document === 'undefined' ? 'KEYRING_WORKER_RPC' : 'WORKER_RPC'
    chrome.runtime.sendMessage(
      { type, method, payload, ...(transactionContext ? { transactionContext } : {}) },
      response => {
        clearTimeout(timeoutId)

        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message))
          return
        }

        resolve((response ?? {}) as OffscreenRpcResponse)
      }
    )
  })
}

function sendInterruptibleJournalBatch(
  payload: RPCSchema['wallet.prepareSyncBatchWithJournal']['request'],
  timeout: number,
  signal: AbortSignal
): Promise<OffscreenRpcResponse> {
  if (signal.aborted) return Promise.resolve({ result: 'interrupted' })
  const request = sendOffscreenRpcOnce('wallet.prepareSyncBatchWithJournal', payload, timeout)
  const { walletId, batchId, ownerId, ownerStartedAt } = payload
  const interrupt = () => {
    void sendOffscreenRpcOnce(
      'wallet.interruptSyncBatch',
      { walletId, batchId, ownerId, ownerStartedAt },
      getRpcTimeout('wallet.interruptSyncBatch')
    ).catch(() => {})
  }
  signal.addEventListener('abort', interrupt, { once: true })
  if (signal.aborted) interrupt()
  return request.finally(() => signal.removeEventListener('abort', interrupt))
}

// Plain `init` is rejected while the wallet is dirty (worker reuses in-memory
// state), so pre-retry recovery must go through `wallet.reload` which resets
// the worker wallet and restores it from the persisted IndexedDB snapshot.
async function maybeReloadWalletBeforeRetry(payload: {
  walletId?: string
  dbKey?: string
  network?: Network
  lightwalletdUrl?: string
}): Promise<void> {
  const walletId = payload?.walletId
  if (!walletId) return

  const network = payload.network ?? DEFAULT_NETWORK
  const dbKey = payload.dbKey ?? `${network}_${walletId}`
  const config = getNetworkConfig(network)
  const lightwalletdUrl = payload.lightwalletdUrl ?? config.rpcUrl

  await sendOffscreenRpcOnce(
    'wallet.reload',
    {
      walletId,
      dbKey,
      network,
      lightwalletdUrl,
      lightwalletdFallbackUrls:
        lightwalletdUrl === config.rpcUrl ? config.lightwalletdFallbackUrls : [],
      compactBlockCdn: config.compactBlockCdn
    },
    getRpcTimeout('wallet.reload')
  ).catch(err => {
    console.warn('[ZcashWorkerClient] WALLET_DIRTY pre-retry reload failed:', err)
  })
}

export function onZcashWorkerCreated(listener: WorkerCreatedListener | null): void {
  workerCreatedListener = listener
}

async function ensureOffscreenDocument(): Promise<void> {
  // Check Offscreen API availability
  if (!chrome.offscreen || !chrome.offscreen.hasDocument || !chrome.offscreen.createDocument) {
    throw new Error(
      'Offscreen API not available. Chrome 109+ required. Current version: ' +
        (navigator.userAgent.match(/Chrome\/(\d+)/) || ['', 'unknown'])[1]
    )
  }

  // Ensure Offscreen Document exists (with concurrency control)
  let hasDocument = false
  try {
    hasDocument = await chrome.offscreen.hasDocument()
  } catch (err) {
    console.warn('[ZcashWorkerClient] Failed to check Offscreen Document:', err)
    hasDocument = false
  }

  // `hasDocument()` may become true before the new document has installed its
  // message listener. Always join an in-flight creation and register the ready
  // listener before creating the document so concurrent callers cannot send an
  // RPC into that gap and lose the response port.
  if (creatingOffscreen) {
    await creatingOffscreen
    await waitForOffscreenReady()
  } else if (!hasDocument) {
    offscreenReady = null
    const ready = waitForOffscreenReady()

    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: chrome.runtime.getURL('src/offscreen/index.html'),
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: 'Run Zcash WASM Worker for cryptographic operations'
      })
      .then(() => {
        console.log('[ZcashWorkerClient] Offscreen Document created')
      })
      .catch(err => {
        console.error('[ZcashWorkerClient] Failed to create Offscreen:', err)
        throw err
      })
      .finally(() => {
        creatingOffscreen = null
      })

    await creatingOffscreen
    await ready
  }
}

export async function forwardTransportPrivateFetchToOffscreen(
  request: TransportRelayRequest,
  signal: AbortSignal
): Promise<TransportRelayResponse> {
  await ensureOffscreenDocument()
  return sendTransportRelayMessage(
    TRANSPORT_PRIVATE_FETCH_OFFSCREEN_MESSAGE,
    request,
    AbortSignal.any([signal, AbortSignal.timeout(PRIVATE_TRANSPORT.relayTimeoutMs)])
  )
}

export async function prewarmTransportTunnelInOffscreen(origins: readonly string[]): Promise<void> {
  await ensureOffscreenDocument()
  await chrome.runtime.sendMessage({ type: TRANSPORT_TUNNEL_PREWARM_OFFSCREEN_MESSAGE, origins })
}

export async function closeTransportTunnelInOffscreen(): Promise<void> {
  if (!(await chrome.offscreen.hasDocument())) return
  await chrome.runtime.sendMessage({ type: TRANSPORT_TUNNEL_CLOSE_OFFSCREEN_MESSAGE })
}

// Forward RPC to Offscreen Document (Extension only)
async function forwardToOffscreen<T = any>(
  method: string,
  payload: any,
  transactionContext?: ZcashTransactionContext,
  dispatch?: (timeout: number) => Promise<OffscreenRpcResponse>,
  fallbackCount = 0
): Promise<T> {
  await ensureOffscreenDocument()

  // Send RPC to Offscreen with method-specific timeout
  const timeout = getRpcTimeout(method, fallbackCount)
  const retryDelays = OFFSCREEN_RPC_RETRY_METHODS.has(method)
    ? WALLET_CONFIG.SYNC.OFFSCREEN_RPC_RETRY_DELAYS_MS
    : []
  const maxAttempts = retryDelays.length + 1

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const response = await (dispatch
      ? dispatch(timeout)
      : sendOffscreenRpcOnce(method, payload, timeout, transactionContext))

    if (response.error) {
      const canRetry =
        response.retryable === true &&
        isRetryableWalletRpcError(response.error) &&
        attempt < maxAttempts - 1

      if (canRetry) {
        if (isWalletDirtyError(response.error) && attempt === maxAttempts - 2) {
          await maybeReloadWalletBeforeRetry(payload)
        }
        await sleep(retryDelays[attempt])
        continue
      }

      throw decodeWorkerRpcError({
        error: response.error,
        errorType: response.errorType,
        txId: response.txId,
        txIds: response.txIds
      })
    }

    return response.result as T
  }

  throw new Error(`Offscreen RPC failed after ${maxAttempts} attempts: ${method}`)
}

export function forwardKeyringRpcToOffscreen<T>(
  method: string,
  payload: Readonly<Record<string, unknown>>
): Promise<T> {
  const fallbackCount = LIGHTWALLETD_NETWORK_METHODS.has(method)
    ? (getNetworkConfig(DEFAULT_NETWORK).lightwalletdFallbackUrls?.length ?? 0)
    : 0
  return forwardToOffscreen<T>(method, payload, undefined, undefined, fallbackCount)
}

export async function applyZeroIndexerOptionsToActiveWorker(
  network: Network,
  options: ZeroIndexerOptions | null
): Promise<void> {
  if (!(await chrome.offscreen.hasDocument())) return
  await forwardToOffscreen('zeroIndexer.setOptions', { network, options })
}

export class WorkerInitializationCancelledError extends Error {}

export class ZcashWorkerClient {
  onLateTransactionResult?: (event: LateTransactionResult) => void | Promise<void>

  // WASM initialization state
  private initDedup = new DedupPromise<boolean | 'empty'>()
  private isInitialized = false

  // Account ready state (seedPhrase + accountId set)
  private accountReady = new ReadyFlag()

  // Identity — each client binds to a specific wallet
  walletId: string

  // Config state
  private network: Network = DEFAULT_NETWORK
  private lightwalletdUrl: string = getNetworkConfig(DEFAULT_NETWORK).rpcUrl
  private lightwalletdFallbackUrls: readonly string[] = []
  private compactBlockCdnUrl: string | null =
    getNetworkConfig(DEFAULT_NETWORK).compactBlockCdn?.baseUrl ?? null
  private dbBytes: Uint8Array | undefined = undefined
  private dbKey: string | undefined = undefined

  // Environment detection
  private environment: 'extension' | 'offscreen'

  constructor(walletId: string) {
    this.walletId = walletId
    this.environment = detectEnvironment()
  }

  /**
   * Mark account as ready (called by wallet-core when seedPhrase and accountId are set)
   */
  markAccountReady(): void {
    this.accountReady.markReady()
  }

  /**
   * Wait for account to be ready
   */
  private async ensureAccountReady(): Promise<void> {
    await this.accountReady.wait()
  }

  private initWorker() {
    if (worker) return

    // Extension environment (Background/Popup/Windows): DO NOT create Worker
    // All RPC will be forwarded to Offscreen Document
    if (this.environment === 'extension') {
      console.log('[ZcashWorker] Extension mode: will use Offscreen Document')
      return
    }

    // Offscreen environment: create Worker directly
    if (typeof Worker === 'undefined') {
      console.error('[ZcashWorker] Worker is not available in this environment')
      throw new Error('Web Worker is not supported in this environment')
    }

    console.log('[ZcashWorker] Offscreen mode: creating Worker directly')
    worker = new Worker(new URL('./zcash.worker.ts', import.meta.url), {
      type: 'module'
    })

    // Handle responses
    worker.onmessage = (event: MessageEvent<RPCResponse<any>>) => {
      const { id, result, error } = event.data
      const pending = pendingRequests.get(id)

      if (!pending) {
        this.onWorkerEvent?.(event.data)
        return
      }

      pendingRequests.delete(id)
      if (pending.timedOut) {
        pending.onLateResult?.(event.data)
        return
      }
      if (error) {
        pending.reject(decodeWorkerRpcError(event.data as OffscreenRpcResponse & { error: string }))
      } else {
        pending.resolve(result)
      }
    }

    worker.onerror = error => {
      error.preventDefault()
      console.warn('[ZcashWorker] Worker error:', error.message)
      this.handleWorkerCrash(error.message || 'Worker error')
    }
    workerCleanup = workerCreatedListener?.(worker)
  }

  recoverWorkerAfterRpcTimeout(method: string, payload?: { walletId?: string }): void {
    markWalletUnhealthyFromRpc(method, payload)
    if (!WORKER_RECOVERY_ON_TIMEOUT_METHODS.has(method)) return
    this.handleWorkerCrash(`RPC timeout: ${method}`)
  }

  recreateWorker(): void {
    this.handleWorkerCrash('forced worker recreate', true)
    if (this.environment === 'offscreen') {
      this.initWorker()
    }
  }

  isUnhealthy(): boolean {
    return unhealthyWalletIds.has(this.walletId)
  }

  clearUnhealthy(): void {
    unhealthyWalletIds.delete(this.walletId)
  }

  abortPendingInit(): void {
    if (this.initDedup.isPending) {
      this.initDedup.abort(
        new WorkerInitializationCancelledError('Wallet initialization cancelled')
      )
    }
  }

  invalidateInitialization(): void {
    this.isInitialized = false
    this.abortPendingInit()
    this.accountReady.reset()
  }

  async forceRecreateWorkerIfNeeded(): Promise<void> {
    if (!this.isUnhealthy()) return
    if (this.environment === 'extension') {
      await this.request('worker.recreate', { walletId: this.walletId })
    } else {
      this.recreateWorker()
    }
    this.clearUnhealthy()
    this.isInitialized = false
    this.initDedup.reset()
  }

  private handleWorkerCrash(reason: string, intentional = false): void {
    const message = intentional
      ? `Worker request cancelled: ${reason}`
      : `Worker crashed: ${reason}`
    if (intentional) {
      console.info(
        `[ZcashWorker] ${message}; cancelling ${pendingRequests.size} pending request(s)`
      )
    } else {
      console.warn(
        `%c[ZcashWorker] ${message} — rejecting ${pendingRequests.size} pending request(s), will auto-recover on next call`,
        'background: #FF4444; color: #FFF; font-weight: bold; padding: 2px 6px; border-radius: 4px;'
      )
    }
    for (const [id, pending] of pendingRequests) {
      pending.reject(new Error(message))
      pendingRequests.delete(id)
    }
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      workerCleanup?.()
      workerCleanup = undefined
      try {
        worker.terminate()
      } catch {
        /* ignore */
      }
      worker = null
    }
    this.isInitialized = false
    this.initDedup.reset()
  }

  onWorkerEvent?: (message: unknown) => void

  configureMempool(subscription: import('./mempool-observer').MempoolSubscription | null): void {
    if (this.environment !== 'offscreen') return
    worker?.postMessage({ type: 'CONFIGURE_MEMPOOL', subscription })
  }

  async init(
    network: Network,
    lightwalletdUrl: string,
    dbBytes?: Uint8Array,
    dbKey?: string
  ): Promise<void> {
    const config = getNetworkConfig(network)
    const fallbackUrls =
      lightwalletdUrl === config.rpcUrl ? (config.lightwalletdFallbackUrls ?? []) : []
    const compactBlockCdnUrl = config.compactBlockCdn?.baseUrl ?? null
    const configChanged =
      this.network !== network ||
      this.lightwalletdUrl !== lightwalletdUrl ||
      JSON.stringify(this.lightwalletdFallbackUrls) !== JSON.stringify(fallbackUrls) ||
      this.compactBlockCdnUrl !== compactBlockCdnUrl

    this.network = network
    this.lightwalletdUrl = lightwalletdUrl
    this.lightwalletdFallbackUrls = fallbackUrls
    this.compactBlockCdnUrl = compactBlockCdnUrl

    if (dbBytes) {
      this.dbBytes = dbBytes
    }
    if (dbKey) {
      this.dbKey = dbKey
    }

    // dbKey alone should not force re-init when already initialized —
    // it's just a fallback for first-time loading from IndexedDB.
    // Only explicit dbBytes or config change warrants re-init.
    const needsReinit = !this.isInitialized || configChanged || dbBytes
    if (needsReinit) {
      this.isInitialized = false
      this.initDedup.reset()
      return this.ensureInitialized()
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.isInitialized) return

    // Re-resolve the active RPC URL at send time: a client whose cached URL
    // predates an endpoint switch must never recreate the wallet on the old
    // endpoint (config resolution is preference-aware per network)
    const config = getNetworkConfig(this.network)
    this.lightwalletdUrl = config.rpcUrl
    this.lightwalletdFallbackUrls = config.lightwalletdFallbackUrls ?? []
    this.compactBlockCdnUrl = config.compactBlockCdn?.baseUrl ?? null
    const connection = {
      lightwalletdUrl: this.lightwalletdUrl,
      lightwalletdFallbackUrls: this.lightwalletdFallbackUrls,
      compactBlockCdn: config.compactBlockCdn
    }

    await this.initDedup.run(
      async () => {
        if (this.environment === 'extension') {
          await this.reconcileWallet()
        }
        if (this.environment === 'extension' && this.dbKey && !this.dbBytes) {
          return this.request('init', {
            walletId: this.walletId,
            network: this.network,
            ...connection,
            dbKey: this.dbKey
          })
        }
        return this.request('init', {
          walletId: this.walletId,
          network: this.network,
          ...connection,
          dbBytes: this.dbBytes
        })
      },
      () => {
        this.isInitialized = true
        this.dbBytes = undefined
        this.dbKey = undefined
      }
    )
  }

  /**
   * Generic RPC call method
   */
  private async request<M extends RPCMethod>(
    method: M,
    payload: RPCSchema[M]['request'],
    transactionContext?: ZcashTransactionContext
  ): Promise<RPCSchema[M]['response']> {
    // Extension environment (Background/Popup/Windows): forward to Offscreen
    if (this.environment === 'extension') {
      return forwardToOffscreen(
        method,
        payload,
        transactionContext,
        undefined,
        this.lightwalletdFallbackUrls.length
      )
    }

    // Offscreen or Web environment: use local Worker
    return this.requestToWorker(
      method,
      payload,
      transactionContext,
      this.lightwalletdFallbackUrls.length
    )
  }

  /**
   * Direct RPC call to Worker (used by Offscreen)
   * Public method for Offscreen to handle forwarded RPCs
   */
  async requestToWorker<M extends RPCMethod>(
    method: M,
    payload: RPCSchema[M]['request'],
    transactionContext?: ZcashTransactionContext,
    fallbackCount = 0
  ): Promise<RPCSchema[M]['response']> {
    if (method === 'init') {
      const initPayload = payload as RPCSchema['init']['request']
      payload = {
        ...initPayload,
        zeroIndexerOptions: await readZeroIndexerOptionsForWorker(initPayload.network)
      } as RPCSchema[M]['request']
    }
    if (!worker) {
      this.initWorker()
    }

    const id = (messageId++).toString()
    const timeout = getRpcTimeout(method, fallbackCount)
    const transactionWalletId = isTransactionMutation(method)
      ? (payload as { walletId?: unknown }).walletId
      : undefined
    const onLateResult =
      isTransactionMutation(method) && typeof transactionWalletId === 'string'
        ? (response: RPCResponse<RPCMethod>) => {
            void Promise.resolve()
              .then(() =>
                this.onLateTransactionResult?.({
                  method,
                  walletId: transactionWalletId,
                  transactionContext,
                  response
                })
              )
              .catch(() => {
                console.warn('[ZcashWorkerClient] Late transaction result handling failed')
              })
          }
        : undefined

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        const pending = pendingRequests.get(id)
        if (pending?.onLateResult) {
          pending.timedOut = true
        } else {
          pendingRequests.delete(id)
        }
        this.recoverWorkerAfterRpcTimeout(method, payload as { walletId?: string })
        reject(new TimeoutError(`Worker RPC timeout: ${method}`))
      }, timeout)

      pendingRequests.set(id, {
        onLateResult,
        resolve: val => {
          clearTimeout(timeoutId)
          resolve(val)
        },
        reject: err => {
          clearTimeout(timeoutId)
          reject(err)
        }
      })

      const message: RPCRequest<M> = { id, method, payload }
      if (worker) {
        worker.postMessage(message)
      } else {
        clearTimeout(timeoutId)
        pendingRequests.delete(id)
        console.error('[ZcashWorkerClient] Worker is null before postMessage!')
        reject(new Error('Worker not initialized'))
      }
    })
  }

  // --- Public API Methods ---
  // All methods automatically call ensureInitialized() internally

  // Mnemonic
  async generateMnemonic(wordCount: number): Promise<string> {
    await this.ensureInitialized()
    return this.request('mnemonic.generate', { wordCount })
  }

  async validateMnemonic(phrase: string): Promise<boolean> {
    await this.ensureInitialized()
    return this.request('mnemonic.validate', { phrase })
  }

  async mnemonicToSeed(phrase: string): Promise<Uint8Array> {
    await this.ensureInitialized()
    return this.request('mnemonic.toSeed', { phrase })
  }

  async mnemonicToAddresses(phrase: string, accountIndex: number, network: Network) {
    await this.ensureInitialized()
    return this.request('mnemonic.toAddresses', { phrase, accountIndex, network })
  }

  async reset(options?: { force?: boolean; strict?: boolean }): Promise<void> {
    if (this.isInitialized || options?.force) {
      try {
        if (options?.force && this.environment === 'extension') {
          await this.reconcileWallet(true)
        }
        await this.request('wallet.reset', { walletId: this.walletId })
      } catch (e) {
        if (options?.strict) throw e
        console.warn('Reset RPC failed', e)
      }
    }

    this.isInitialized = false
    this.initDedup.abort()
    this.accountReady.reset()
    this.dbKey = undefined
    this.dbBytes = undefined
  }

  private wid(): string {
    return this.walletId
  }

  async createAccount(
    seedPhrase: string,
    accountIndex: number,
    birthdayHeight?: number
  ): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.createAccount', {
      walletId: this.wid(),
      seedPhrase,
      accountIndex,
      birthdayHeight
    })
  }

  async createAccountFromSession(accountIndex: number, birthdayHeight?: number): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.createAccountFromSession', {
      walletId: this.wid(),
      accountIndex,
      birthdayHeight
    })
  }

  async getSessionAddresses(accountIndex: number, network: Network) {
    // Public derivation only requires a bound credential capsule; it must not
    // initialize or mutate either network's wallet database.
    return this.request('wallet.getSessionAddresses', {
      walletId: this.wid(),
      accountIndex,
      network
    })
  }

  async getAccountIds(): Promise<number[]> {
    await this.ensureInitialized()
    return this.request('wallet.getAccountIds', { walletId: this.wid() })
  }

  async getAccountHdIndex(accountId: number): Promise<number | null> {
    await this.ensureInitialized()
    return this.request('wallet.getAccountHdIndex', { walletId: this.wid(), accountId })
  }

  async getBonsaiBalance(address: string) {
    await this.ensureInitialized()
    return this.request('wallet.getBonsaiBalance', { walletId: this.wid(), address })
  }

  async getBonsaiStatus() {
    await this.ensureInitialized()
    return this.request('wallet.getBonsaiStatus', { walletId: this.wid() })
  }

  async getBonsaiReceiveAddresses(
    network: Network,
    globalUnlockEpoch: string,
    signal: AbortSignal
  ): Promise<RPCSchema['credential.getBonsaiReceiveAddresses']['response']> {
    if (signal.aborted) return []
    await waitForSharedPromise(this.ensureInitialized(), signal)
    const method = 'credential.getBonsaiReceiveAddresses'
    const target = { walletId: this.wid(), requestId: crypto.randomUUID() }
    const payload = { ...target, network, globalUnlockEpoch }
    return forwardToOffscreen(
      method,
      payload,
      undefined,
      async timeout => {
        if (signal.aborted) return { result: [] }
        const request = sendOffscreenRpcOnce(method, payload, timeout)
        const cancelMethod = 'credential.cancelBonsaiReceiveAddresses'
        let cancellation: Promise<unknown> | undefined
        const cancel = () => {
          cancellation ??= sendOffscreenRpcOnce(
            cancelMethod,
            target,
            getRpcTimeout(cancelMethod)
          ).catch(() => {})
        }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          const response = await request
          return signal.aborted ? { result: [] } : response
        } catch (error) {
          cancel()
          await cancellation
          if (signal.aborted) return { result: [] }
          throw error
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
      this.lightwalletdFallbackUrls.length
    )
  }

  async getBonsaiAccountPage(
    accountId: number,
    startIndex: number,
    checkpoint?: BonsaiDiscoveryCheckpoint
  ): Promise<BonsaiDiscovery> {
    await this.ensureInitialized()
    return this.request('credential.getBonsaiAccountPage', {
      walletId: this.wid(),
      accountId,
      startIndex,
      ...(checkpoint === undefined ? {} : { checkpoint })
    })
  }

  async quoteBonsaiTransfer(
    params: Omit<RPCSchema['credential.quoteBonsaiTransfer']['request'], 'walletId'>
  ): Promise<RPCSchema['credential.quoteBonsaiTransfer']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('credential.quoteBonsaiTransfer', { ...params, walletId: this.wid() })
  }

  async getBalance(accountId: number): Promise<RPCSchema['wallet.getBalance']['response']> {
    await this.ensureInitialized()
    return this.request('wallet.getBalance', { walletId: this.wid(), accountId })
  }

  async requestVoting<Method extends VotingMethod>(
    method: Method,
    payload: RPCSchema[NoInfer<Method>]['request']
  ): Promise<RPCSchema[Method]['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request(method, payload)
  }

  async getUnifiedAddresses(accountId: number) {
    await this.ensureInitialized()
    return this.request('wallet.getUnifiedAddresses', { walletId: this.wid(), accountId })
  }

  async getNextShieldedAddress(accountId: number) {
    await this.ensureInitialized()
    return this.request('wallet.getNextShieldedAddress', { walletId: this.wid(), accountId })
  }

  async getTransactionHistory(
    accountId: number
  ): Promise<RPCSchema['wallet.getTransactionHistory']['response']> {
    await this.ensureInitialized()
    return this.request('wallet.getTransactionHistory', { walletId: this.wid(), accountId })
  }

  async getWalletSummary(
    options?: WalletSummaryOptions
  ): Promise<RPCSchema['wallet.getWalletSummary']['response']> {
    await this.ensureInitialized()
    return this.request('wallet.getWalletSummary', {
      walletId: this.wid(),
      allowDuringSync: options?.allowDuringSync,
      requireFresh: options?.requireFresh
    })
  }

  async reloadWallet(options?: {
    dbKey?: string
    recreateWorker?: boolean
    resetWallet?: boolean
    syncRecovery?: boolean
    requireSnapshot?: boolean
    network?: Network
    lightwalletdUrl?: string
  }): Promise<{ generation: number }> {
    const network = options?.network ?? this.network
    const config = getNetworkConfig(network)
    const lightwalletdUrl = options?.lightwalletdUrl ?? config.rpcUrl
    const lightwalletdFallbackUrls =
      lightwalletdUrl === config.rpcUrl ? (config.lightwalletdFallbackUrls ?? []) : []
    this.isInitialized = false
    this.initDedup.abort()
    const result = await this.request('wallet.reload', {
      walletId: this.wid(),
      network,
      lightwalletdUrl,
      lightwalletdFallbackUrls,
      compactBlockCdn: config.compactBlockCdn,
      dbKey: options?.dbKey,
      recreateWorker: options?.recreateWorker,
      resetWallet: options?.resetWallet,
      syncRecovery: options?.syncRecovery,
      requireSnapshot: options?.requireSnapshot
    })
    // Sync client config only after the worker actually reloaded, so a failed
    // reload keeps configChanged detection working for the next init attempt
    this.network = network
    this.lightwalletdUrl = lightwalletdUrl
    this.lightwalletdFallbackUrls = lightwalletdFallbackUrls
    this.compactBlockCdnUrl = config.compactBlockCdn?.baseUrl ?? null
    this.isInitialized = true
    this.dbKey = options?.dbKey
    return result
  }

  async reconcileWallet(force = false): Promise<boolean> {
    return this.request('wallet.reconcile', { walletId: this.wid(), ...syncOwner, force })
  }

  async syncNextBatch(batchSize?: number): Promise<boolean> {
    await this.ensureInitialized()
    return this.request('wallet.syncNextBatch', { walletId: this.wid(), batchSize })
  }

  /**
   * Journal-aware sync: execute one batch (download + scan) and persist journal entry.
   * Returns committed journal metadata, an interruption, or null if no range remains.
   * The journal entry is written to IndexedDB in the offscreen/worker context to
   * avoid serializing large byte arrays through chrome.runtime.sendMessage.
   */
  async prepareSyncBatchWithJournal(
    batchSize?: number,
    network?: string,
    journalWalletId?: string,
    refresh?: boolean,
    signal?: AbortSignal
  ): Promise<JournalSyncBatchResult> {
    if (signal?.aborted) return 'interrupted'
    await this.ensureInitialized()
    const payload = {
      ...syncOwner,
      walletId: this.wid(),
      batchId: crypto.randomUUID(),
      batchSize,
      network,
      journalWalletId,
      refresh
    }
    if (signal && this.environment === 'extension') {
      return forwardToOffscreen('wallet.prepareSyncBatchWithJournal', payload, undefined, timeout =>
        sendInterruptibleJournalBatch(payload, timeout, signal)
      )
    }
    return this.request('wallet.prepareSyncBatchWithJournal', payload)
  }

  /** Run session-level setup (subtree roots, chain tip, transparent UTXOs) once
   *  before a multi-batch catch-up so subsequent batches can skip it. */
  async syncSessionSetup(): Promise<void> {
    await this.ensureInitialized()
    await this.request('wallet.syncSessionSetup', { walletId: this.wid() })
  }

  async replayJournalEntries(
    network: string,
    journalWalletId: string,
    options?: JournalReplayOptions
  ): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.replayJournalEntries', {
      walletId: this.wid(),
      network,
      journalWalletId,
      allowAfterAbort: options?.allowAfterAbort,
      debugRequestId: options?.debugRequestId
    })
  }

  async processTransparentHistory(
    signal: AbortSignal
  ): Promise<RPCSchema['wallet.processTransparentHistory']['response'] | null> {
    await this.ensureInitialized()
    if (signal.aborted) return null
    const payload = { walletId: this.wid(), sliceId: crypto.randomUUID() }
    const cancel = () => {
      void this.request('wallet.cancelTransparentHistory', payload).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await this.request('wallet.processTransparentHistory', payload)
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  async getLatestBlock(): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.getLatestBlock', { walletId: this.wid() })
  }

  async getAccountBirthday(accountId: number): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.getAccountBirthday', { walletId: this.wid(), accountId })
  }

  async persistDb(key: string, options?: WalletSnapshotOptions): Promise<void> {
    await this.ensureInitialized()
    if (this.environment === 'extension') {
      const saved = await this.request('wallet.persistDb', {
        walletId: this.wid(),
        key,
        allowDuringSyncSession: options?.allowDuringSyncSession,
        debugRequestId: options?.debugRequestId
      })
      if (options?.requireWrite && saved !== true) throw new Error('Wallet snapshot was not saved')
    } else {
      const result = await this.requestToWorker('wallet.dbToBytes', { walletId: this.wid() })
      const chunks = (Array.isArray(result) ? result : [result]).map(c =>
        c instanceof Uint8Array ? c : new Uint8Array(c as ArrayBuffer)
      )
      await saveWalletDb(key, chunks)
    }
  }

  async commitSyncCheckpoint(network: Network): Promise<number> {
    return this.request('wallet.commitSyncCheckpoint', {
      walletId: this.wid(),
      network,
      ...syncOwner
    })
  }

  async sendTransaction(
    params: Omit<RPCSchema['transaction.send']['request'], 'walletId'>,
    transactionContext?: ZcashTransactionContext
  ): Promise<RPCSchema['transaction.send']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('transaction.send', { ...params, walletId: this.wid() }, transactionContext)
  }

  // --- Hardware wallet (watch-only UFVK + external PCZT signing) ---
  // PCZT payloads are base64 strings; watch-only accounts have no seedPhrase,
  // so these methods don't gate on ensureAccountReady().

  async createAccountUfvk(
    params: Omit<RPCSchema['wallet.createAccountUfvk']['request'], 'walletId'>
  ): Promise<number> {
    await this.ensureInitialized()
    return this.request('wallet.createAccountUfvk', { ...params, walletId: this.wid() })
  }

  async pcztCreate(
    params: Omit<RPCSchema['pczt.create']['request'], 'walletId'>
  ): Promise<RPCSchema['pczt.create']['response']> {
    await this.ensureInitialized()
    return this.request('pczt.create', { ...params, walletId: this.wid() })
  }

  async pcztShieldCreate(
    accountId: number,
    marginalFeeZats?: number,
    feeQuoteId?: string
  ): Promise<RPCSchema['pczt.shieldCreate']['response']> {
    await this.ensureInitialized()
    return this.request('pczt.shieldCreate', {
      accountId,
      marginalFeeZats,
      feeQuoteId,
      walletId: this.wid()
    })
  }

  async pcztProveSend(
    fullBase64: string,
    signedBase64: string,
    submissionDeadline?: number
  ): Promise<string> {
    await this.ensureInitialized()
    return this.request('pczt.proveSend', {
      fullBase64,
      signedBase64,
      walletId: this.wid(),
      ...(submissionDeadline === undefined ? {} : { submissionDeadline })
    })
  }

  async pcztLedgerPayload(redactedBase64: string, accountIndex: number) {
    await this.ensureInitialized()
    return this.request('pczt.ledgerPayload', {
      redactedBase64,
      accountIndex,
      walletId: this.wid()
    })
  }

  async pcztApplyLedgerSignatures(
    redactedBase64: string,
    accountIndex: number,
    signatures: RPCSchema['pczt.applyLedgerSignatures']['request']['signatures']
  ): Promise<string> {
    await this.ensureInitialized()
    return this.request('pczt.applyLedgerSignatures', {
      redactedBase64,
      accountIndex,
      signatures,
      walletId: this.wid()
    })
  }

  async estimateTransferFee(
    params: Omit<RPCSchema['transaction.estimateFee']['request'], 'walletId'>
  ): Promise<RPCSchema['transaction.estimateFee']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('transaction.estimateFee', { ...params, walletId: this.wid() })
  }

  async getFeeQuote(
    accountId?: number,
    accountIndex?: number
  ): Promise<RPCSchema['transaction.getFeeQuote']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('transaction.getFeeQuote', {
      accountId,
      accountIndex,
      walletId: this.wid()
    })
  }

  async estimateMaxTransfer(
    params: Omit<RPCSchema['transaction.estimateMaxTransfer']['request'], 'walletId'>
  ): Promise<RPCSchema['transaction.estimateMaxTransfer']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('transaction.estimateMaxTransfer', { ...params, walletId: this.wid() })
  }

  async estimateShieldFee(
    params: Omit<RPCSchema['transaction.estimateShieldFee']['request'], 'walletId'>
  ): Promise<RPCSchema['transaction.estimateShieldFee']['response']> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request('transaction.estimateShieldFee', { ...params, walletId: this.wid() })
  }

  async oneClickShield(
    params: Omit<RPCSchema['transaction.oneclick_shield']['request'], 'walletId'>,
    transactionContext?: ZcashTransactionContext
  ): Promise<string> {
    await this.ensureInitialized()
    await this.ensureAccountReady()
    return this.request(
      'transaction.oneclick_shield',
      { ...params, walletId: this.wid() },
      transactionContext
    )
  }

  async signMessage(
    params: RPCSchema['message.sign']['request']
  ): Promise<RPCSchema['message.sign']['response']> {
    await this.ensureInitialized()
    return this.request('message.sign', params)
  }

  async beginSyncSession(): Promise<void> {
    await this.request('wallet.beginSyncSession', { walletId: this.wid(), ...syncOwner })
  }

  async endSyncSession(): Promise<void> {
    await this.request('wallet.endSyncSession', { walletId: this.wid(), ...syncOwner })
  }

  async markDirty(): Promise<void> {
    await this.request('wallet.markDirty', { walletId: this.wid() })
  }

  getInitStatus(): { isInitialized: boolean; isLoading: boolean } {
    return {
      isInitialized: this.isInitialized,
      isLoading: this.initDedup.isPending && !this.isInitialized
    }
  }

  async waitForInitialized(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (this.isInitialized) return true
      if (this.initDedup.isPending) {
        await new Promise(resolve => setTimeout(resolve, 100))
        continue
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return this.isInitialized
  }
}

/**
 * Factory for creating per-wallet client instances.
 * Caches clients by walletId to avoid re-creation.
 */
const clientInstances = new Map<string, ZcashWorkerClient>()

export function getWorkerClient(walletId: string): ZcashWorkerClient {
  let client = clientInstances.get(walletId)
  if (!client) {
    client = new ZcashWorkerClient(walletId)
    clientInstances.set(walletId, client)
  }
  return client
}

export function removeWorkerClient(walletId: string): void {
  clientInstances.delete(walletId)
}

/**
 * Bare worker access for Offscreen Document (no walletId needed, just forwards RPC).
 * Uses a special "__offscreen__" walletId that's never actually used for routing.
 */
let offscreenClient: ZcashWorkerClient | null = null

export function getOffscreenClient(): ZcashWorkerClient {
  if (!offscreenClient) {
    offscreenClient = new ZcashWorkerClient('__offscreen__')
  }
  return offscreenClient
}
