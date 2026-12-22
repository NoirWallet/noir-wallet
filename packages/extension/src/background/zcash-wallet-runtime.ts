import { zcashDeviceOperations } from '@/core/keyring/domain/hardware-capabilities'
import {
  ZcashWalletCore,
  isRetryableWalletRpcError,
  isWalletDirtyError,
  isAccountAlreadyExistsError
} from '@/core/zcash/wallet-core'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { deriveZcashViewingKeyIdentities } from '@/infrastructure/keyring/zcash-viewing-key'
import {
  createLedgerHardwareCredential,
  isZcashHardwareKeySource,
  parseStoredHardwareCredential,
  resolveHardwareZcashCredentialForDerivation
} from '@/core/wallet/hardware-wallet-data'
import { formatWalletName } from '@/lib/format'
import { createDebugRequestId, logDebugTiming, logger, traceDebugStage } from '@/lib/logger'
import type { FeeQuote, QuotedFeeEstimate } from '@/config/fee'
import type { MaxTransferEstimate, RPCSchema } from '@/core/worker/types'
import { MnemonicGenerator } from '@/core/wallet/mnemonic'
import type {
  Network,
  SyncReason,
  AccountData,
  AccountAddresses,
  WalletItem,
  ZcashBalance,
  AddressType,
  FundingSource,
  SendTransactionParams,
  HardwareWalletData,
  Transaction,
  TransactionType
} from '@/types'
import type { Nu8PaymentReview, TransactionDetail } from '@/types/wallet'
import {
  loadWalletDb,
  hasWalletDb,
  getJournalManifest,
  loadJournalScanRanges,
  clearJournalEntries,
  loadTransactions,
  deleteVotingState,
  deleteWalletPersistenceAndQuarantine,
  deleteWalletRecords,
  blockAccountRecords,
  blockVotingState,
  getBlockedAccountIndexes,
  deleteAllWalletData,
  getWalletPersistenceQuarantine,
  quarantineWalletPersistence,
  finishSyncJournalRecovery
} from '@/lib/indexed-db'
import {
  isRecoverableSyncJournal,
  type WalletPersistenceQuarantineRecord
} from '@/lib/indexed-db-quarantine'
import {
  flushWalletStore,
  prepareWalletStoreForUse,
  rehydrateWalletStore,
  resetWalletStoreMetadata,
  useWalletStore
} from '@/store/wallet-store'
import {
  commitWalletMetadataDeletion,
  getDeletedAccountIndexes,
  markWalletBackupVerified,
  readWalletMetadata,
  rememberSoftwareNearSelectionDecisions,
  selectRetainedReimportAccount
} from '@/lib/wallet-metadata-storage'
import {
  getWalletsNeedingSecretPhraseBackup,
  matchesWalletBackupWords,
  type WalletBackupVerification
} from '@/core/wallet/secret-phrase-backup'
import {
  buildAccountKey,
  flushAccountDataStore,
  useAccountDataStore
} from '@/store/account-data-store'
import {
  clearImportedAccountPreferences,
  readImportedAccountPreferenceFlags
} from '@/lib/imported-account-preferences-storage'
import { getNetworkConfig, getZcashRpcPoolKey, DEFAULT_NETWORK } from '@/lib/runtime-network'
import { bonsaiQueryFailure } from '@/core/zcash/wallet-rpc-errors'
import { ZcashSyncRequiredError } from '@/core/zcash/transfer-result'
import {
  ensureBonsaiEnabled,
  ensureRpcEndpointPreferencesLoaded,
  isBonsaiEnabled,
  syncActiveRpcEndpointPreferencesFromStorage
} from '@/infrastructure/chains/rpc-endpoints'
import { safeBig } from '@/lib/big'
import { normalizeTxHash } from '@/lib/tx-history-dedup'
import { reconcileMempoolReceives } from './zcash-mempool-activity'
import { notifyBalanceChanged } from '@/store/balance/updates'
import {
  isMnemonicWordCount,
  WALLET_CONFIG,
  ZEC_DECIMALS,
  type MnemonicWordCount
} from '@/config/wallet'
import { assertNewPassword } from '@/core/wallet/password-policy'
import { getZcashConfirmationHeight, resolveMinedTransactionStatus } from '@/lib/transaction-status'
import { formatAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import type { WasmTransactionEntry } from '@/core/worker/types'
import {
  discoverBonsaiAccount,
  findBonsaiReceiverIndex,
  projectBonsaiBalance,
  projectBonsaiHistory,
  reserveBonsaiBroadcast,
  type BonsaiAccountProjection
} from '@/core/zcash/bonsai'
import {
  matchesNu8PaymentRecord,
  Nu8NativeQuoteRegistry,
  resolveNu8PaymentReceiver,
  type Nu8PaymentBinding,
  type Nu8PaymentSource
} from '@/core/zcash/nu8-payment'
import { createBackgroundRheaSwapService, readRheaZcashTransferDeadline } from './rhea-swap'
import {
  mapWasmAccountBalanceToZcashBalance,
  zeroZcashBalance,
  type WasmAccountBalanceSummary
} from '@/core/wallet/balance-summary'
import {
  fetchTransparentReceiveTransactions,
  fetchMissingTransparentSendRecipients
} from '@/core/wallet/transparent-history'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { shouldMarkSyncJobInterrupted, syncJobStore } from '@/lib/sync-job-store'
import {
  runSpendabilitySnapshotRefresh,
  runWithSpendabilityRecovery
} from '@/core/wallet/spendability-recovery'
import { isSyncOccupyingWallet } from './sync-status-policy'
import { clearSyncAbort, signalSyncAbort } from '@/lib/sync-abort'
import {
  withTimeout,
  TimeoutError,
  waitForDelayOrAbort,
  waitForSharedPromise
} from '@/lib/async-utils'
import { TransactionRecipientRecovery } from './transaction-recipient-recovery'
import { mapWasmAccountAddresses, mergeAccountAddresses } from '@/core/zcash/account-addresses'
import { lightwalletd } from '@/infrastructure/chains/zcash/lightwalletd-client'
import { withRetry, isRpcEndpointError } from '@/lib/errors'
import {
  forwardKeyringRpcToOffscreen,
  getWorkerClient,
  markWalletWorkerUnhealthy,
  WorkerInitializationCancelledError
} from '@/core/worker/client'
import { clearZcashMcaCache } from '@/core/services/zcash-mca-cache'
import { resolveAccountIdForRemoval } from './account-removal-account-id'
import { normalizeAccountName } from '@/core/wallet/account-name'
import {
  isSoftwareAccountIndex,
  selectNextZcashAccountIndex,
  softwareAccountPreviewIndexes,
  usableSoftwareAccountIndexes
} from '@/core/wallet/account-index'
import { clearIdentityCache } from '@/core/wallet/identity-cache'
import type { BirthdayHeightSource } from '@/lib/zcash-birthday'
import { hasPendingZcashTxForWallet } from '@/core/wallet/pending-zcash-tx'
import {
  isAccountNetworkEnabled,
  isAccountProjected,
  supportsZcashViewingKeyExport,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import {
  mergeShieldedReceiveAddressHistory,
  selectShieldedReceiveAddress,
  shieldedReceiveAddress
} from '@/core/wallet/shielded-address-history'
import {
  replaceV1CredentialPassword,
  type V1PlaintextCredential
} from '@/core/wallet/v1-password-change'
import { credentialSession } from './credential-session'
import { generateCanonicalMnemonic } from '@/infrastructure/keyring/multichain/canonical-mnemonic-generator'
import {
  getFullZcashRecoveryBirthdayHeight,
  getRetainedZcashHardwareBirthdayHeight,
  getSafeNewWalletBirthdayHeight,
  isValidZcashBirthdayHeight,
  selectCachedChainTipHeight
} from '@/core/wallet/birthday-height'

export type ResolvedBirthdayHeight = {
  height: number
  source: BirthdayHeightSource
}

const OPTIONAL_NEW_WALLET_CHAIN_TIP_TIMEOUT_MS = 10_000

export type SyncOutcome = {
  status: 'completed' | 'aborted' | 'failed' | 'skipped' | 'partial'
  error?: string
  reason?: SyncReason
}

function normalizeSupportedMnemonic(seedPhrase: string): string {
  const normalized = seedPhrase.trim().split(/\s+/).join(' ')
  if (!isMnemonicWordCount(normalized.split(' ').length)) {
    throw new Error('Invalid seed phrase')
  }
  return normalized
}

type SyncBlocksOptions = {
  signal: AbortSignal
  yieldSignal?: AbortSignal
  priority?: 'foreground' | 'background'
  waitForTipAdvance?: boolean
  settlementHeight?: number | null
  maxDurationMs?: number
  routine?: boolean
  refreshBalancesBeforeCompletion?: () => Promise<void>
}

/**
 * Unlock credential resolved from encrypted storage.
 * Software wallets decrypt a seed phrase; hardware wallets decrypt the UFVK
 * payload (decryption success doubles as password verification).
 */
type WalletCredential =
  | { kind: 'seed'; seedPhrase: string }
  | { kind: 'hardware'; hw: HardwareWalletData }

function formatEtaForLog(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000)
  if (totalSeconds < 60) return '<1min'
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.ceil((totalSeconds % 3600) / 60)
  if (hours > 0) return `~${hours}h${minutes}m`
  return `~${minutes}min`
}

function logSyncPersisted(prefix: string, detail: string): void {
  console.log(
    `%c${prefix} [SYNC PERSISTED] ${detail}`,
    'background: #00F7A5; color: #000; font-weight: bold; padding: 4px 8px; border-radius: 4px; font-size: 10px;'
  )
}

function logSyncBatch(prefix: string, detail: string): void {
  console.log(
    `%c${prefix} [SYNC] ${detail}`,
    'color: #F59E0B; font-weight: bold; padding: 4px 8px; border-radius: 4px; font-size: 10px;'
  )
}

function logSyncDone(prefix: string, detail: string): void {
  console.log(
    `%c${prefix} [SYNC DONE] ${detail}`,
    'background: #00F7A5; color: #000; font-weight: bold; padding: 6px 12px; border-radius: 4px; font-size: 13px;'
  )
}

function isNearChainTip(scannedHeight: number, tipHeight: number): boolean {
  if (tipHeight <= 0) return false
  return tipHeight - scannedHeight <= WALLET_CONFIG.SYNC.SILENT_SYNC_THRESHOLD_BLOCKS
}

function getPartialSyncProgress(
  scannedHeight: number,
  baseHeight: number,
  tipHeight: number,
  additionalScannedBlocks = 0
) {
  if (tipHeight > 0 && scannedHeight >= tipHeight) return 99
  if (tipHeight <= baseHeight) return 0
  const scannedBlocks = Math.max(0, scannedHeight - baseHeight) + additionalScannedBlocks
  const percent = Math.round((scannedBlocks / (tipHeight - baseHeight)) * 100)
  return Math.min(98, Math.max(0, percent))
}

function recordScannedRange(
  ranges: Array<{ start: number; end: number }>,
  start: number,
  end: number
): void {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) {
    return
  }
  let first = 0
  while (first < ranges.length && ranges[first].end < start) first++
  let next = first
  while (next < ranges.length && ranges[next].start <= end) {
    start = Math.min(start, ranges[next].start)
    end = Math.max(end, ranges[next].end)
    next++
  }
  ranges.splice(first, next - first, { start, end })
}

function getScanBatchLimit(remaining: number): number {
  const { SCAN_BATCH_MIN_BLOCKS, SCAN_BATCH_MAX_BLOCKS, SCAN_TARGET_BATCHES } = WALLET_CONFIG.SYNC
  const batchCount = Math.max(
    2,
    Math.min(SCAN_TARGET_BATCHES, Math.floor(remaining / SCAN_BATCH_MIN_BLOCKS))
  )
  return Math.max(
    SCAN_BATCH_MIN_BLOCKS,
    Math.min(SCAN_BATCH_MAX_BLOCKS, Math.ceil(remaining / batchCount))
  )
}

function getScanBatchSize(remaining: number, limit: number): number {
  const minimum = WALLET_CONFIG.SYNC.SCAN_BATCH_MIN_BLOCKS
  if (remaining <= 0) return minimum
  if (remaining <= limit) return remaining
  if (remaining - limit < minimum) return Math.max(minimum, Math.ceil(remaining / 2))
  return limit
}

function isSpendabilityMetadataError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('WALLET_SPENDABILITY_INCONSISTENT')
}

// Snapshot + trim the journal once this many batches accumulate, so an abrupt
// termination (killed service worker, closed browser) never leaves a long
// replay window for the next startup.
const JOURNAL_CHECKPOINT_BATCHES = 10

type AccountMappingEntry = {
  wasmAccountId: number
  hdIndex: number
}

type BonsaiSession = {
  walletId: string
  network: Network
  account: AccountData
  core: ZcashWalletCore
  canApply: () => boolean
}

type PaymentEstimateRequest = (
  | { type: 'ESTIMATE_ZCASH_TRANSFER_FEE'; amount: string }
  | { type: 'ESTIMATE_ZCASH_MAX_TRANSFER' }
) & { to: string; debugRequestId?: string } & (
    | { fundingSource: 'bonsai'; sourceAddress: string }
    | {
        fundingSource: Exclude<FundingSource, 'bonsai'>
        memo?: string
        marginalFeeZats: number
        feeQuoteId?: string
        sourceAddress?: string
        intent?: Nu8PaymentReview['intent']
      }
  )

type WalletSummaryCacheEntry = {
  latestHeight: number
  summary: Awaited<ReturnType<ZcashWalletCore['getWalletSummary']>>
}

function wasmTxidToHex(txid: number[]): string {
  return Array.from(txid)
    .reverse()
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

function mapWasmKind(kind: string): TransactionType {
  if (kind === 'send' || kind === 'receive' || kind === 'shield') return kind
  return 'receive'
}

function wasmEntryToTransaction(
  entry: WasmTransactionEntry,
  account: AccountData,
  network: Network,
  chainTip: number,
  scannedHeight: number
): TransactionDetail {
  const txHash = wasmTxidToHex(entry.txid)
  const expiryHeight = entry.expiry_height
  const transparentReceive = Number(entry.transparent_received_zatoshis ?? 0) > 0
  const type: TransactionType = transparentReceive ? 'receive' : mapWasmKind(entry.kind)
  const confirmationState = resolveMinedTransactionStatus(
    entry.status,
    entry.mined_height,
    chainTip,
    scannedHeight
  )
  const fromType: AddressType = transparentReceive
    ? 'transparent'
    : (entry.funding_source ?? 'shielded')
  const zatoshis = safeBig(
    transparentReceive ? entry.transparent_received_zatoshis || 0 : entry.amount_zatoshis || 0
  )
    .abs()
    .toFixed(0)

  return {
    id: `wasm_${txHash}`,
    txHash,
    ...(expiryHeight != null && Number.isSafeInteger(expiryHeight) && expiryHeight > 0
      ? { expiryHeight }
      : {}),
    ...confirmationState,
    type,
    amount: formatAmount(zatoshis, ZEC_DECIMALS),
    to: transparentReceive ? account.addresses.transparent || '' : '',
    from: '',
    fromType,
    memo: entry.memo || undefined,
    fee:
      type !== 'receive' && entry.fee_zatoshis
        ? formatAmount(String(entry.fee_zatoshis), ZEC_DECIMALS)
        : '0',
    timestamp: Number(entry.timestamp ?? 0) * 1000,
    blockHeight: entry.mined_height ?? undefined,
    network
  }
}

export class BackgroundZcashWalletRuntime {
  private nu8NativeQuotes?: Nu8NativeQuoteRegistry

  private get nativeQuotes() {
    return (this.nu8NativeQuotes ??= new Nu8NativeQuoteRegistry())
  }
  private walletCores = new Map<string, ZcashWalletCore>()
  private walletCoreLastUsed = new Map<string, number>()
  private walletCoreLocks = new Map<string, Promise<void>>()
  private password: string | null = null
  private passwordGeneration = 0
  private sessionCredentialWalletId: string | null = null
  private isInitialized: boolean = false
  private network: Network = DEFAULT_NETWORK
  private currentWalletId: string | null = null
  private activeRestorePromise: Promise<void> | null = null
  private activeRestoreAbort: AbortController | null = null
  private activeRestoreWalletId: string | null = null
  private reloadMutexByWallet = new Map<string, Promise<void>>()
  private activeSyncWalletIds = new Set<string>()
  private syncPreflightWalletIds = new Set<string>()
  private walletRuntimeGeneration = new Map<string, number>()
  private automaticResyncAttemptedWalletIds = new Set<string>()
  private failedJournalRecoveries = new WeakMap<ZcashWalletCore, number>()
  private spendabilityRecoveryAttemptedWalletIds = new Set<string>()
  private spendabilityRecoveryByWallet = new Map<string, Promise<void>>()
  private purgingWalletIds = new Set<string>()
  private accountMappingCache = new Map<string, AccountMappingEntry>()
  private walletSummaryCache = new Map<string, WalletSummaryCacheEntry>()
  private bonsaiHistoryFreshUntil = new WeakMap<BonsaiAccountProjection, number>()
  private wasmTxHistoryCache = new Map<string, WasmTransactionEntry[]>()
  private historyRefreshFailures = new Set<string>()
  private historyRefreshRevisions = new Map<string, number>()
  private readonly recipientRecovery = new TransactionRecipientRecovery({
    isActive: (network, walletId, accountId) =>
      !this.isLocked() &&
      this.network === network &&
      !this.purgingWalletIds.has(walletId) &&
      !!this.store.getAccount(walletId, accountId),
    getOwnedAddresses: walletId =>
      new Set(
        this.store
          .getWallet(walletId)
          ?.accounts.map(account => account.addresses.transparent)
          .filter(Boolean)
      ),
    load: loadTransactions,
    lookup: (transactions, ownedAddresses, network, accountKey, signal) =>
      fetchMissingTransparentSendRecipients(transactions, ownedAddresses, {
        baseUrl: getNetworkConfig(network).nodeRpcUrl,
        cacheKey: accountKey,
        signal
      }),
    write: (accountKey, write, options) =>
      writeLocalActivity('legacy-zcash', accountKey, write, options),
    notify: async accountKey => {
      await chrome.runtime
        .sendMessage({
          type: 'TRANSACTION_UPDATED',
          accountKey,
          transactionId: 'recipient-recovery'
        })
        .catch(() => {})
    }
  })
  onSyncRequested: (() => void) | null = null
  onSyncAbortRequested: ((walletId?: string) => void) | null = null

  private async withWalletCoreLock<T>(walletId: string, fn: () => Promise<T>): Promise<T> {
    while (this.walletCoreLocks.has(walletId)) {
      await this.walletCoreLocks.get(walletId)
    }
    let resolve: () => void
    const lock = new Promise<void>(r => {
      resolve = r
    })
    this.walletCoreLocks.set(walletId, lock)
    try {
      return await fn()
    } finally {
      this.walletCoreLocks.delete(walletId)
      resolve!()
    }
  }

  private getOrCreateWalletCore(walletId: string): ZcashWalletCore {
    let core = this.walletCores.get(walletId)
    if (!core) {
      this.evictIdleCores()
      const lightwalletdUrl = getNetworkConfig(this.network).rpcUrl
      core = new ZcashWalletCore({
        walletId,
        network: this.network,
        lightwalletdUrl
      })
      this.walletCores.set(walletId, core)
    }
    this.walletCoreLastUsed.set(walletId, Date.now())
    return core
  }

  private isWalletActivelySyncing(walletId: string): boolean {
    return isSyncOccupyingWallet(
      this.isWalletSyncOperationActive(walletId),
      this.accountDataStore.getWalletSyncState(this.network, walletId).isSyncing,
      this.syncPreflightWalletIds.has(walletId)
    )
  }

  private isWalletSyncOperationActive(walletId: string): boolean {
    return this.activeSyncWalletIds.has(walletId)
  }

  isWalletSyncing(walletId: string): boolean {
    return this.isWalletSyncOperationActive(walletId)
  }

  async waitForWalletSyncIdle(walletId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.isWalletActivelySyncing(walletId)) return true
      await new Promise(r => setTimeout(r, 200))
    }
    return false
  }

  private async isWalletSyncActiveAcrossContexts(walletId: string): Promise<boolean> {
    if (this.isWalletActivelySyncing(walletId)) return true
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_SYNC_STATE', walletId })
      return response?.isActive === true || response?.isSyncing === true
    } catch {
      return this.isWalletActivelySyncing(walletId)
    }
  }

  private async waitForWalletSyncIdleAcrossContexts(
    walletId: string,
    timeoutMs: number
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!(await this.isWalletSyncActiveAcrossContexts(walletId))) return true
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    return false
  }

  private async hasPendingJournal(walletId: string): Promise<boolean> {
    try {
      const manifest = await getJournalManifest(this.network, walletId)
      return !!manifest && manifest.nextSeq > (manifest.baseSnapshotSeq ?? 0)
    } catch {
      return false
    }
  }

  private async safePostReplaySummary(
    walletId: string,
    accountId: string | undefined,
    core: ZcashWalletCore,
    fullyScannedHeight: number
  ): Promise<number> {
    try {
      const postReplaySummary = await core.getWalletSummary()
      if (postReplaySummary) {
        return Math.max(fullyScannedHeight, postReplaySummary.fully_scanned_height || 0)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn(`post-replay getWalletSummary failed: ${msg}`, walletId, accountId)
      await core.markDirty().catch(() => {})
      await getWorkerClient(walletId)
        .forceRecreateWorkerIfNeeded()
        .catch(() => {})
    }
    return fullyScannedHeight
  }

  private async getJournalBatchCount(walletId: string): Promise<number> {
    try {
      const manifest = await getJournalManifest(this.network, walletId)
      if (!manifest) return 0
      return Math.max(0, manifest.nextSeq - (manifest.baseSnapshotSeq ?? 0))
    } catch {
      return 0
    }
  }

  private async flushJournalAndGetScannedHeight(
    walletId: string,
    accountId: string | undefined,
    core: ZcashWalletCore,
    network: Network,
    debugRequestId?: string
  ): Promise<number | undefined> {
    const pending = await traceDebugStage(debugRequestId, 'background-has-journal', () =>
      this.hasPendingJournal(walletId)
    )
    if (pending) {
      const journalBatches = await traceDebugStage(debugRequestId, 'background-journal-count', () =>
        this.getJournalBatchCount(walletId)
      )
      logger.log(`Replaying ${journalBatches} journal entries before persist`, walletId, accountId)
      await traceDebugStage(debugRequestId, 'background-replay-roundtrip', () =>
        core.replayJournalEntries(network, walletId, { allowAfterAbort: true, debugRequestId })
      )
      this.clearWalletSummaryCache(walletId)
    }
    const summary = await traceDebugStage(debugRequestId, 'background-post-replay-summary', () =>
      core.getWalletSummary()
    )
    return summary?.fully_scanned_height
  }

  private async waitForSyncIdle(walletId: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.isWalletSyncOperationActive(walletId)) return
      await new Promise(r => setTimeout(r, 200))
    }
  }

  private async ensureSingleWalletSyncTarget(walletId: string): Promise<void> {
    for (const otherId of [...this.activeSyncWalletIds]) {
      if (otherId !== walletId) {
        logger.warn('abort non-current sync', walletId, otherId)
        this.onSyncAbortRequested?.(otherId)
        await signalSyncAbort(otherId).catch(() => {})
        this.abortSyncForWallet(otherId)
      }
    }

    if (this.isWalletSyncOperationActive(walletId)) {
      this.onSyncAbortRequested?.(walletId)
      await signalSyncAbort(walletId).catch(() => {})
      await this.waitForSyncIdle(walletId, 30_000)
    }

    await clearSyncAbort(walletId).catch(() => {})
  }

  private async snapshotBeforeReset(walletId: string): Promise<void> {
    const core = this.walletCores.get(walletId)
    if (!core) return

    const pendingJournal = await this.hasPendingJournal(walletId)
    if (!pendingJournal) return

    try {
      await this.persistWalletDb(walletId)
      await clearJournalEntries(this.network, walletId).catch(() => {})
      logger.log('Snapshot saved before wallet core reset (journal flushed)', walletId)
    } catch (err: any) {
      logger.warn(
        `Snapshot before reset failed: ${err?.message || String(err)}`,
        walletId,
        undefined,
        err
      )
    }
  }

  private async resetWalletCoreSafely(
    walletId: string,
    options?: { discard?: boolean }
  ): Promise<void> {
    const core = this.walletCores.get(walletId)
    if (!core && !options?.discard) return

    if (this.isWalletSyncOperationActive(walletId)) {
      this.onSyncAbortRequested?.(walletId)
      await this.waitForSyncIdle(walletId, 30_000)
    }

    if (!options?.discard) {
      await this.snapshotBeforeReset(walletId)
    }

    if (options?.discard) {
      await getWorkerClient(walletId).reset({ force: true, strict: true })
    } else {
      try {
        await core!.reset()
      } catch {
        /* ignore */
      }
    }
    this.walletCores.delete(walletId)
    this.walletCoreLastUsed.delete(walletId)
  }

  private evictIdleCores(): void {
    const max = WALLET_CONFIG.SYNC.MAX_WALLET_INSTANCES

    if (this.activeSyncWalletIds.size > 1) {
      const keepId = this.currentWalletId || this.store.currentWalletId
      logger.warn(
        `abort non-current sync: ${this.activeSyncWalletIds.size} wallets syncing concurrently`
      )
      for (const syncingId of [...this.activeSyncWalletIds]) {
        if (syncingId !== keepId) {
          signalSyncAbort(syncingId).catch(() => {})
          this.abortSyncForWallet(syncingId)
          this.onSyncAbortRequested?.(syncingId)
        }
      }
    }

    if (this.walletCores.size < max) return

    const entries = [...this.walletCoreLastUsed.entries()]
      .filter(([id]) => id !== this.currentWalletId && !this.isWalletActivelySyncing(id))
      .sort((a, b) => a[1] - b[1])

    while (this.walletCores.size >= max && entries.length > 0) {
      const [oldestId] = entries.shift()!
      const core = this.walletCores.get(oldestId)
      if (core) {
        void this.snapshotBeforeReset(oldestId).finally(() => {
          core.reset().catch(() => {})
        })
        this.walletCores.delete(oldestId)
        this.walletCoreLastUsed.delete(oldestId)
        logger.log('Evicted idle walletCore', oldestId)
      }
    }

    if (this.walletCores.size >= max) {
      logger.warn(
        `Cannot evict wallet cores: all candidates are actively syncing (${this.walletCores.size}/${max})`
      )
    }
  }

  private get accountDataStore() {
    return useAccountDataStore.getState()
  }

  private get store() {
    return useWalletStore.getState()
  }

  private setSessionPassword(password: string | null): void {
    this.password = password
    this.passwordGeneration += 1
  }

  private advanceWalletRuntimeGeneration(walletId: string): void {
    this.walletRuntimeGeneration.set(
      walletId,
      (this.walletRuntimeGeneration.get(walletId) ?? 0) + 1
    )
  }

  synchronizeActiveWalletFromStore(): void {
    this.currentWalletId = this.store.currentWalletId
  }

  isHardwareWallet(walletId?: string | null): boolean {
    const wid = walletId || this.currentWalletId
    if (!wid) return false
    return isZcashHardwareKeySource(this.store.getWallet(wid)?.keySource)
  }

  /**
   * Decrypt the wallet's credential with the given password.
   * Returns null when the password is wrong or no credential exists.
   */
  private async loadWalletCredential(
    walletId: string,
    password: string
  ): Promise<WalletCredential | null> {
    if (this.isHardwareWallet(walletId)) {
      const hw = await SecureStorage.loadHardwareWalletData(walletId, password)
      return hw ? { kind: 'hardware', hw } : null
    }
    const seedPhrase = await SecureStorage.loadWalletSeedPhrase(walletId, password)
    return seedPhrase ? { kind: 'seed', seedPhrase } : null
  }

  private async inspectWalletCredential(
    wallet: WalletItem,
    password: string,
    hardwareAccount?: { derivationIndex: number; network: Network }
  ): Promise<
    | { status: 'valid'; credential: WalletCredential }
    | { status: 'missing' }
    | { status: 'invalid' }
    | { status: 'wrong_password' }
  > {
    const hardware = isZcashHardwareKeySource(wallet.keySource)
    const result = await SecureStorage.inspectEncryptedCredential(
      `${hardware ? 'hw' : 'seed'}_${wallet.id}`,
      password
    )
    if (result.status !== 'valid') return result
    if (hardware) {
      try {
        const parsed = parseStoredHardwareCredential(result.data)
        if (parsed.vendor !== wallet.keySource) return { status: 'invalid' }
        const hw = resolveHardwareZcashCredentialForDerivation(parsed, hardwareAccount)
        if (!hw) {
          return { status: 'invalid' }
        }
        return {
          status: 'valid',
          credential: { kind: 'hardware', hw }
        }
      } catch {
        return { status: 'invalid' }
      }
    }
    const value = result.data
    if (!value || typeof value !== 'object' || !('seedPhrase' in value)) {
      return { status: 'invalid' }
    }
    const seedPhrase = value.seedPhrase
    return typeof seedPhrase === 'string' && seedPhrase.trim()
      ? { status: 'valid', credential: { kind: 'seed', seedPhrase } }
      : { status: 'invalid' }
  }

  /**
   * Create the WASM account for `account` using the wallet's credential.
   * Also binds the session credential to the core.
   */
  private async createWasmAccount(
    walletId: string,
    account: AccountData,
    core: ZcashWalletCore,
    credential: WalletCredential
  ): Promise<void> {
    try {
      if (credential.kind === 'hardware') {
        const source = this.store.getWallet(walletId)?.keySource
        if (!isZcashHardwareKeySource(source)) throw new Error('Hardware wallet changed')
        await core.createAccountFromUfvk({
          accountName: account.name,
          ufvk: credential.hw.ufvk,
          seedFingerprintHex: credential.hw.seedFingerprintHex,
          accountHdIndex: account.derivationIndex,
          keySource: zcashDeviceOperations(source).pcztFormat,
          birthdayHeight: getRetainedZcashHardwareBirthdayHeight(
            account.birthdayHeight,
            this.network
          )
        })
      } else {
        await core.createAccount(
          credential.seedPhrase,
          account.derivationIndex,
          account.birthdayHeight || 0
        )
        core.setSeedPhrase(credential.seedPhrase, account.derivationIndex)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // A concurrent unlock/sync flow may have already created this account in
      // the same WASM instance. The duplicate is rejected, but the account
      // exists, so adopt it instead of failing the optimistic unlock.
      if (isAccountAlreadyExistsError(msg)) {
        const restored = await core.restoreFromDB(account.derivationIndex)
        if (!restored) throw e
        this.bindCredentialToCore(core, credential, account.derivationIndex)
        logger.log('Adopted concurrently-created account', walletId, account.id)
        return
      }
      throw e
    }
  }

  /**
   * Bind the session credential to a core whose WASM account already exists.
   */
  private bindCredentialToCore(
    core: ZcashWalletCore,
    credential: WalletCredential,
    derivationIndex: number
  ): void {
    if (credential.kind === 'hardware') {
      core.setWatchOnly(derivationIndex)
    } else {
      core.setSeedPhrase(credential.seedPhrase, derivationIndex)
    }
  }

  private accountMappingKey(walletId: string, accountId: string): string {
    return `${this.network}:${walletId}:${accountId}`
  }

  private setAccountMapping(
    walletId: string,
    accountId: string,
    wasmAccountId: number,
    hdIndex: number
  ): void {
    this.accountMappingCache.set(this.accountMappingKey(walletId, accountId), {
      wasmAccountId,
      hdIndex
    })
  }

  private getAccountMapping(walletId: string, accountId: string): AccountMappingEntry | undefined {
    return this.accountMappingCache.get(this.accountMappingKey(walletId, accountId))
  }

  private transactionHistoryCacheKey(walletId: string, accountId: string): string {
    return `${walletId}:${accountId}`
  }

  hasTransactionHistoryRefreshFailure(walletId: string, accountId: string): boolean {
    return this.historyRefreshFailures.has(`${this.network}:${walletId}:${accountId}`)
  }

  private clearTransactionHistoryCache(walletId?: string, accountId?: string): void {
    this.recipientRecovery.cancel(walletId, accountId)
    if (!walletId) {
      this.wasmTxHistoryCache.clear()
      this.historyRefreshFailures.clear()
      return
    }

    if (accountId) {
      this.wasmTxHistoryCache.delete(this.transactionHistoryCacheKey(walletId, accountId))
      this.historyRefreshFailures.delete(`${this.network}:${walletId}:${accountId}`)
      return
    }

    const prefix = `${walletId}:`
    for (const key of this.wasmTxHistoryCache.keys()) {
      if (key.startsWith(prefix)) {
        this.wasmTxHistoryCache.delete(key)
      }
    }
    for (const key of this.historyRefreshFailures) {
      if (key.startsWith(`${this.network}:${walletId}:`)) this.historyRefreshFailures.delete(key)
    }
  }

  private clearAccountMappingCache(walletId?: string, accountId?: string): void {
    if (!walletId) {
      this.accountMappingCache.clear()
      return
    }
    for (const key of [...this.accountMappingCache.keys()]) {
      const parts = key.split(':')
      if (parts[1] !== walletId) continue
      if (accountId && parts[2] !== accountId) continue
      this.accountMappingCache.delete(key)
    }
  }

  private clearWalletSummaryCache(walletId?: string): void {
    if (!walletId) {
      this.walletSummaryCache.clear()
      return
    }
    this.walletSummaryCache.delete(walletId)
  }

  private clearRuntimeCaches(walletId?: string, accountId?: string): void {
    if (!walletId) {
      this.clearAccountMappingCache()
      this.clearWalletSummaryCache()
      this.clearTransactionHistoryCache()
      clearIdentityCache()
      clearZcashMcaCache()
      return
    }

    this.clearAccountMappingCache(walletId, accountId)
    this.clearWalletSummaryCache(walletId)
    this.clearTransactionHistoryCache(walletId, accountId)
    clearIdentityCache(walletId, accountId)
    clearZcashMcaCache(walletId, accountId)
  }

  private async readSyncProgressFromWasm(
    walletId: string,
    core: ZcashWalletCore,
    options?: {
      forSyncDecision?: boolean
      tipMaxAgeMs?: number
      signal?: AbortSignal
      knownTip?: number
    }
  ) {
    options?.signal?.throwIfAborted()
    if (options?.forSyncDecision) this.clearWalletSummaryCache(walletId)
    const cached = this.walletSummaryCache.get(walletId)

    const [latestResult, summaryResult] = await Promise.allSettled([
      // Network reads must not occupy the wallet's serialized WASM queue: a
      // stalled endpoint would also block the local summary and account switch.
      options?.knownTip ??
        lightwalletd(getNetworkConfig(this.network), {
          signal: options?.signal
        }).getLatestBlockHeight(options?.tipMaxAgeMs),
      core.getWalletSummary({ allowDuringSync: true })
    ])
    options?.signal?.throwIfAborted()
    const latestHeight =
      latestResult.status === 'fulfilled' ? latestResult.value : (cached?.latestHeight ?? 0)
    const networkTipError =
      latestResult.status === 'rejected'
        ? Object.assign(new Error('Failed to resolve chain height from network'), {
            cause: latestResult.reason
          })
        : undefined
    const summary =
      summaryResult.status === 'fulfilled' ? summaryResult.value : (cached?.summary ?? null)
    this.walletSummaryCache.set(walletId, { latestHeight, summary })
    const fullyScanned = summary?.fully_scanned_height ?? 0
    const chainTip = Math.max(latestHeight, summary?.chain_tip_height ?? 0)
    const dirty =
      summaryResult.status === 'rejected' && isWalletDirtyError(String(summaryResult.reason))
    if (options?.forSyncDecision) {
      logger.log(
        `[SYNC WASM] fullyScanned=${fullyScanned} chainTip=${chainTip}${dirty ? ' (dirty)' : ''}`,
        walletId
      )
    }
    return { fullyScanned, chainTip, summary, dirty, networkTipError }
  }

  private cancelActiveRestore(walletId?: string, allWallets = false): void {
    const restoreWalletId = this.activeRestoreWalletId
    if (allWallets || !walletId || walletId === restoreWalletId) {
      this.activeRestoreAbort?.abort()
      this.activeRestoreAbort = null
      this.activeRestorePromise = null
      this.activeRestoreWalletId = null
    }
    const affectedWalletIds = (
      allWallets
        ? [...this.walletCores.keys(), restoreWalletId, this.currentWalletId]
        : walletId
          ? [walletId]
          : [restoreWalletId, this.currentWalletId]
    ).filter((id): id is string => !!id)
    for (const affectedWalletId of new Set(affectedWalletIds)) {
      getWorkerClient(affectedWalletId).abortPendingInit()
    }
  }

  private async reloadWalletRuntime(
    walletId: string,
    options: {
      mode: 'resync' | 'interrupted' | 'dirty' | 'rpc_switch' | 'spendability'
      dbKey?: string
      recreateWorker?: boolean
      resetWallet?: boolean
      lightwalletdUrl?: string
    }
  ): Promise<void> {
    const existing = this.reloadMutexByWallet.get(walletId)
    if (existing) {
      await existing
      return
    }

    const task = (async () => {
      this.advanceWalletRuntimeGeneration(walletId)
      logger.log(`[WALLET RELOAD] starting mode=${options.mode}`, walletId)
      this.cancelActiveRestore(walletId)
      await this.ensureSingleWalletSyncTarget(walletId)

      const dbKey = options.dbKey ?? `${this.network}_${walletId}`
      const core = this.getOrCreateWalletCore(walletId)
      core.clearSession()
      await core.reloadRuntime(
        dbKey,
        options.recreateWorker,
        options.resetWallet,
        options.lightwalletdUrl,
        options.mode === 'interrupted'
      )

      this.clearWalletSummaryCache(walletId)
      this.clearRuntimeCaches(walletId)
      getWorkerClient(walletId).clearUnhealthy()
      await clearSyncAbort(walletId).catch(() => {})
      logger.log(`[WALLET RELOAD] completed mode=${options.mode}`, walletId)
    })()

    this.reloadMutexByWallet.set(walletId, task)
    try {
      await task
    } finally {
      this.reloadMutexByWallet.delete(walletId)
    }
  }

  private updateWalletSyncState(
    walletId: string,
    state: {
      isSyncing: boolean
      syncProgress: number
      currentHeight?: number
      latestHeight?: number
      etaMs?: number | null
      syncReason?: SyncReason | null
    }
  ): void {
    const storePatch: Partial<import('@/store/account-data-store').SyncState> = {
      isSyncing: state.isSyncing,
      syncProgress: state.syncProgress,
      ...(state.currentHeight !== undefined && { currentHeight: state.currentHeight }),
      ...(state.latestHeight !== undefined && { latestHeight: state.latestHeight }),
      ...(state.etaMs !== undefined && { etaMs: state.etaMs })
    }
    if (state.syncReason !== undefined) {
      storePatch.syncReason = state.syncReason
    } else if (state.isSyncing) {
      storePatch.lastSyncTime = Date.now()
      storePatch.syncReason = null
    } else if (!state.isSyncing && state.syncProgress >= 100) {
      storePatch.syncReason = null
    }
    this.accountDataStore.setWalletSyncStateFor(this.network, walletId, storePatch)
    if (!state.isSyncing) {
      for (const account of this.store.getWallet(walletId)?.accounts ?? []) {
        if (isAccountNetworkEnabled(account, this.network, 'zcash')) {
          this.broadcastPortfolioUpdate(walletId, account.id)
        }
      }
    }

    this.broadcastSyncProgress({
      ...state,
      syncReason: storePatch.syncReason,
      lastPersistedHeight:
        this.accountDataStore.getWalletSyncState(this.network, walletId).lastPersistedHeight ??
        null,
      walletId
    })
  }

  private updateSyncProgressForWallet(
    walletId: string,
    state: {
      isSyncing: boolean
      syncProgress: number
      currentHeight?: number
      latestHeight?: number
      etaMs?: number | null
      syncReason?: SyncReason | null
    }
  ): void {
    this.updateWalletSyncState(walletId, state)
  }

  private startSyncFor(
    walletId: string,
    options?: { currentHeight?: number; latestHeight?: number }
  ): void {
    const wallet = this.store.getWallet(walletId)
    if (
      !wallet?.accounts.some(account => isAccountNetworkEnabled(account, this.network, 'zcash'))
    ) {
      return
    }
    const currentSyncState = this.accountDataStore.getWalletSyncState(this.network, walletId)
    const syncState = {
      isSyncing: true,
      syncProgress: 0,
      currentHeight: currentSyncState.currentHeight,
      latestHeight: currentSyncState.latestHeight,
      etaMs: null,
      ...options
    }
    this.updateWalletSyncState(walletId, syncState)
    this.requestSync()
  }

  private setBalanceFor(
    walletId: string,
    accountId: string,
    balance: ZcashBalance,
    balanceHeight?: number
  ): void {
    this.accountDataStore.setBalanceFor(this.network, walletId, accountId, balance, balanceHeight)
    this.broadcastPortfolioUpdate(walletId, accountId)
  }

  private broadcastPortfolioUpdate(walletId: string, accountId: string): void {
    void notifyBalanceChanged({ keyDomainId: walletId, accountId, network: this.network }, 'zcash')
  }

  private broadcastBalanceUpdate(walletId: string, accountId: string, balance: ZcashBalance): void {
    chrome.runtime
      .sendMessage({
        type: 'SYNC_PROGRESS',
        network: this.network,
        walletId,
        accountId,
        balance
      })
      .catch(() => {})
  }

  notifySyncStarting(walletId: string): void {
    const snapshot = this.accountDataStore.getWalletSyncState(this.network, walletId)
    const currentHeight = snapshot.currentHeight ?? 0
    const latestHeight = snapshot.latestHeight ?? 0
    if (
      this.isWalletSyncOperationActive(walletId) ||
      this.syncPreflightWalletIds.has(walletId) ||
      (!snapshot.isSyncing &&
        !snapshot.syncReason &&
        snapshot.syncProgress === 100 &&
        isNearChainTip(currentHeight, latestHeight))
    ) {
      return
    }

    this.advanceWalletRuntimeGeneration(walletId)
    this.syncPreflightWalletIds.add(walletId)

    this.updateSyncProgressForWallet(walletId, {
      isSyncing: true,
      syncProgress: snapshot.syncProgress ?? 0,
      currentHeight: snapshot.currentHeight,
      latestHeight: snapshot.latestHeight,
      etaMs: null
    })
  }

  finishSyncPreflight(walletId: string): void {
    if (!this.syncPreflightWalletIds.delete(walletId)) return
    if (this.isWalletSyncOperationActive(walletId)) return
    const snapshot = this.accountDataStore.getWalletSyncState(this.network, walletId)
    if (snapshot.isSyncing) {
      this.updateSyncProgressForWallet(walletId, {
        isSyncing: false,
        syncProgress: snapshot.syncProgress ?? 0,
        currentHeight: snapshot.currentHeight,
        latestHeight: snapshot.latestHeight,
        etaMs: null
      })
    }
  }

  get walletCore(): ZcashWalletCore | null {
    if (!this.currentWalletId) return null
    return this.walletCores.get(this.currentWalletId) || null
  }

  /**
   * Basic initialization - does NOT block on WASM
   * WASM is automatically initialized by Worker Client in the background
   * This method is idempotent - safe to call multiple times
   */
  async initialize(): Promise<void> {
    await prepareWalletStoreForUse()

    if (this.isInitialized && this.walletCore) {
      return
    }

    await ensureRpcEndpointPreferencesLoaded().catch(() => {})

    if (DEFAULT_NETWORK !== this.network) this.clearTransactionHistoryCache()
    this.network = DEFAULT_NETWORK
    if (this.store.currentNetwork !== this.network) {
      this.store.setCurrentNetwork(this.network)
    }

    const walletId = this.store.currentWalletId

    if (walletId) {
      this.currentWalletId = walletId
      const core = this.getOrCreateWalletCore(walletId)
      const network = this.network
      const passwordGeneration = this.passwordGeneration
      const dbKey = `${network}_${walletId}`
      logger.log('Initializing walletCore with persistence key', walletId)

      core
        .initialize(undefined, dbKey)
        .then(() => {
          void (async () => {
            if (!useAccountDataStore.persist.hasHydrated()) {
              await useAccountDataStore.persist.rehydrate()
            }
            if (
              this.store.currentWalletId !== walletId ||
              this.network !== network ||
              this.passwordGeneration !== passwordGeneration
            ) {
              return
            }
            const accountId = this.store.currentAccountId
            if (accountId) await this.refreshCachedBalancesAfterReady(walletId, accountId, core)
          })().catch(() => {
            logger.warn('Cached balance refresh after initialization failed', walletId)
          })
        })
        .catch(err => {
          if (err instanceof WorkerInitializationCancelledError) return
          if (err.message?.includes('Unsupported proto version')) {
            logger.warn(
              'WASM version incompatible; snapshot retained for explicit recovery',
              walletId,
              undefined,
              err
            )
            quarantineWalletPersistence({
              key: dbKey,
              network: this.network,
              walletId,
              reason: 'unsupported-proto-version',
              snapshot: true,
              journal: true
            }).catch(() => {})
          } else {
            logger.error('Background initialization failed:', walletId, undefined, err)
          }
        })
    } else {
      logger.log('No wallet found, pre-initializing WASM for new installation...')
      const tempCore = this.getOrCreateWalletCore('__init__')
      tempCore.initialize().catch(error => {
        if (error instanceof WorkerInitializationCancelledError) return
        logger.error(
          `WASM pre-initialization failed for new installation: ${error instanceof Error ? error.message : String(error)}`,
          undefined,
          undefined,
          error
        )
      })
    }

    this.isInitialized = true

    logger.refreshCache(this.store.wallets)
  }

  /**
   * Persist wallet database to IndexedDB
   * @param walletId - The wallet ID to associate with the database
   */
  async persistWalletDb(walletId: string): Promise<void> {
    if (this.purgingWalletIds.has(walletId)) return
    const core = this.walletCores.get(walletId)
    if (!core) return
    const key = `${this.network}_${walletId}`
    await core.persistDb(key)
  }

  /**
   * Load persisted wallet database from IndexedDB
   * @param walletId - The wallet ID to load the database for
   */
  async loadPersistedDb(walletId: string): Promise<Uint8Array | null> {
    const key = `${this.network}_${walletId}`
    return loadWalletDb(key)
  }
  private async persistWalletDbDuringSync(
    walletId: string,
    debugRequestId?: string
  ): Promise<void> {
    const core = this.walletCores.get(walletId)
    if (!core || this.purgingWalletIds.has(walletId)) {
      throw new Error('Wallet is unavailable for a sync snapshot')
    }
    const key = `${this.network}_${walletId}`
    await traceDebugStage(debugRequestId, 'background-persist-roundtrip', () =>
      core.persistDb(key, { allowDuringSyncSession: true, requireWrite: true, debugRequestId })
    )
  }

  ownsBonsaiReceiver({
    walletId,
    accountId,
    address
  }: {
    walletId: string
    accountId: string
    address: string
  }): boolean {
    const projection = this.accountDataStore.getBalance(
      this.network,
      walletId,
      accountId
    )?.bonsaiAccount
    return (
      isBonsaiEnabled(this.network) && findBonsaiReceiverIndex(projection, address) !== undefined
    )
  }

  applyBroadcastBalance(walletId: string, accountId: string, transaction: Transaction): void {
    if (transaction.fromType !== 'bonsai') return
    const cached = this.accountDataStore.getBalance(this.network, walletId, accountId)
    if (!cached?.bonsaiAccount) return
    const bonsaiAccount = reserveBonsaiBroadcast(cached.bonsaiAccount, transaction)
    const debit = safeBig(cached.bonsaiAccount.confirmedZats)
      .minus(bonsaiAccount.confirmedZats)
      .div(10 ** ZEC_DECIMALS)
    const balance = {
      ...cached,
      bonsaiAccount,
      bonsai: safeBig(cached.bonsai).minus(debit).toFixed(),
      total: safeBig(cached.total).minus(debit).toFixed(),
      confirmed: cached.confirmed && {
        ...cached.confirmed,
        bonsai: safeBig(cached.confirmed.bonsai).minus(debit).toFixed()
      }
    }
    this.setBalanceFor(walletId, accountId, balance)
    this.broadcastBalanceUpdate(walletId, accountId, balance)
  }

  private async prepareBonsaiSession(
    walletId: string,
    accountId: string,
    cancelled: () => boolean
  ) {
    const network = this.network
    const wallet = this.store.getWallet(walletId)
    const account = wallet?.accounts.find(candidate => candidate.id === accountId)
    const core = this.walletCores.get(walletId)
    if (
      !wallet ||
      (wallet.keySource ?? 'software') !== 'software' ||
      wallet.privateKeyScope ||
      !account ||
      !isAccountNetworkEnabled(account, network, 'zcash') ||
      !core
    )
      return

    const generation = this.walletRuntimeGeneration.get(walletId)
    const session = this.passwordGeneration
    const canApply = () =>
      !cancelled() &&
      isBonsaiEnabled(network) &&
      !this.isLocked() &&
      this.network === network &&
      this.store.currentNetwork === network &&
      this.store.currentWalletId === walletId &&
      this.store.currentAccountId === accountId &&
      !this.purgingWalletIds.has(walletId) &&
      this.walletCores.get(walletId) === core &&
      this.walletRuntimeGeneration.get(walletId) === generation &&
      this.passwordGeneration === session
    if (cancelled() || !(await ensureBonsaiEnabled(network)) || !canApply()) return
    if (await this.hasPendingJournal(walletId)) return
    const binding = await credentialSession.getCredentialBinding(walletId)
    const credentialState = await forwardKeyringRpcToOffscreen<'locked' | 'unlocked'>(
      'credential.getState',
      { walletId, ...binding }
    )
    if (
      !canApply() ||
      (credentialState !== 'unlocked' && !(await credentialSession.bindZcashCredential(walletId)))
    )
      return
    if (canApply())
      return {
        walletId,
        network,
        core,
        account,
        canApply,
        globalUnlockEpoch: binding.globalUnlockEpoch
      }
  }

  private async initializeBonsaiAddresses(
    walletId: string,
    accountId: string,
    cancelled: () => boolean
  ): Promise<void> {
    const network = this.network
    const eligible = (wallet: WalletItem) =>
      (wallet.keySource ?? 'software') === 'software' &&
      !wallet.privateKeyScope &&
      !this.purgingWalletIds.has(wallet.id)
    const missing = (account: AccountData) =>
      !account.networkAddresses?.[network]?.bonsai &&
      isAccountNetworkEnabled(account, network, 'zcash')
    if (!this.store.wallets.some(wallet => eligible(wallet) && wallet.accounts.some(missing)))
      return
    const session = await this.prepareBonsaiSession(walletId, accountId, cancelled)
    if (!session) return
    const receivers = await session.core.getBonsaiReceiveAddresses(session.globalUnlockEpoch)
    if (!receivers.length || !session.canApply()) return
    if (
      (await credentialSession.getUnlockEpoch()) !== session.globalUnlockEpoch ||
      !session.canApply()
    )
      return
    for (const receiver of receivers) {
      const wallet = this.store.getWallet(receiver.walletId)
      if (!wallet || !eligible(wallet)) continue
      const account = wallet.accounts.find(item => item.derivationIndex === receiver.accountIndex)
      if (!account || !missing(account)) continue
      this.store.updateAccountInWallets(wallet.id, account.id, {
        addresses: { ...account.addresses, bonsai: receiver.bonsai }
      })
    }
  }

  async refreshBonsaiBalance(walletId: string, signal: AbortSignal) {
    const accountId = this.store.currentAccountId
    if (!accountId || signal.aborted) return
    const session = await this.prepareBonsaiSession(walletId, accountId, () => signal.aborted)
    if (!session) return
    const { network, core, account, canApply } = session
    const wasmId = this.getAccountMapping(walletId, accountId)?.wasmAccountId ?? core.accountId
    if (wasmId == null || (await core.getAccountHdIndex(wasmId)) !== account.derivationIndex) return
    if (!canApply()) return
    const previous = this.accountDataStore.getBalance(network, walletId, accountId)?.bonsaiAccount
    if (!previous && ((await core.getBonsaiStatus()) !== 'ready' || !canApply())) return
    const backfill = () => this.backfillBonsaiHistory(session, wasmId, signal, previous)
    if (
      previous &&
      previous.defaultAddress === account.addresses.bonsai &&
      previous.receivers.every(receiver => receiver.index === 0)
    ) {
      const address = previous.defaultAddress
      let balance
      let stage = 'wallet query'
      try {
        const result = await core.getBonsaiBalance(address)
        stage = 'response validation'
        balance = projectBonsaiBalance(result)
      } catch (error) {
        if (!canApply()) return
        if (bonsaiQueryFailure(error)) throw error
        const reason = isRpcEndpointError(error) ? 'RPC' : stage
        logger.warn(`Bonsai balance ${reason} failed`, walletId, accountId)
        return backfill()
      }
      if (!canApply()) return
      if (
        balance.confirmedZats !== previous.confirmedZats ||
        balance.pendingZats !== previous.pendingZats
      ) {
        await this.publishBonsaiBalance(session, {
          defaultAddress: address,
          receivers: [{ index: 0, address, ...balance }],
          ...balance
        })
        if (!canApply()) return
      } else if ((this.bonsaiHistoryFreshUntil.get(previous) ?? 0) > Date.now()) return
      if (balance.pendingZats === '0') return backfill
    }
    await backfill()
  }

  private async publishBonsaiBalance(session: BonsaiSession, projection: BonsaiAccountProjection) {
    const { network, walletId, account, canApply } = session
    await this.refreshBalances(walletId, {
      canApply,
      discovered: { accountId: account.id, projection }
    })
    if (
      canApply() &&
      this.accountDataStore.getBalance(network, walletId, account.id)?.bonsaiAccount !== projection
    ) {
      logger.warn('Bonsai balance update not applied', walletId, account.id)
    }
  }

  private async backfillBonsaiHistory(
    session: BonsaiSession,
    wasmId: number,
    signal: AbortSignal,
    previous?: BonsaiAccountProjection
  ) {
    const { walletId, network, core, account, canApply } = session
    if (!canApply()) return
    const accountId = account.id
    const accountKey = buildAccountKey(network, walletId, accountId)
    const history: Awaited<ReturnType<typeof core.getBonsaiAccountPage>>['receivers'] = []
    let indexedHeight = 0
    const projection = await discoverBonsaiAccount(async (index, checkpoint) => {
      const page = await core.getBonsaiAccountPage(wasmId, index, checkpoint)
      history.push(...page.receivers.filter(receiver => receiver.history.length > 0))
      indexedHeight = page.height
      return page
    }, canApply)
    if (!projection || !canApply()) return
    const current = this.store.getAccount(walletId, accountId)
    if (!current || !isAccountNetworkEnabled(current, network, 'zcash')) return
    if (
      !previous ||
      projection.receivers.some(
        receiver => !previous.receivers.some(known => known.index === receiver.index)
      )
    ) {
      await core.persistDb(`${network}_${walletId}`, { requireWrite: true })
      if (!canApply()) return
    }
    const addresses = this.store.getAccount(walletId, accountId)?.addresses
    if (!addresses) return
    if (addresses.bonsai !== projection.defaultAddress) {
      this.store.updateAccountInWallets(walletId, accountId, {
        addresses: { ...addresses, bonsai: projection.defaultAddress }
      })
    }
    await this.publishBonsaiBalance(session, projection)
    if (!canApply()) return
    const existing = await loadTransactions(accountKey)
    const rpc = getNetworkConfig(network)
    const transactions = await projectBonsaiHistory(
      history,
      indexedHeight,
      network,
      height => this.getBlockTime(height, signal, rpc),
      existing
    )
    if (!canApply()) return
    const { transactions: persistedTransactions, changed } = await writeLocalActivity(
      'legacy-zcash',
      accountKey,
      { kind: 'discovered-history', transactions },
      { signal, isActive: canApply }
    )
    if (
      canApply() &&
      projection.pendingZats === '0' &&
      !persistedTransactions.some(
        tx => tx.fromType === 'bonsai' && (tx.status === 'pending' || tx.status === 'confirming')
      )
    ) {
      this.bonsaiHistoryFreshUntil.set(
        projection,
        Date.now() + WALLET_CONFIG.SYNC.BONSAI_HISTORY_CACHE_MS
      )
    }
    void reconcileMempoolReceives({ network, walletId, accountId }, persistedTransactions, {
      scan: { height: indexedHeight, isActive: canApply, bonsai: true }
    }).catch(() => {})
    if (changed && canApply()) {
      void chrome.runtime
        .sendMessage({ type: 'TRANSACTION_UPDATED', accountKey, transactionId: 'bonsai-history' })
        .catch(() => {})
    }
  }

  async backfillTransparentHistory(
    walletId: string,
    signal: AbortSignal,
    { refreshProjections = true } = {}
  ): Promise<number | undefined> {
    const core = this.walletCores.get(walletId)
    const network = this.network
    const generation = this.walletRuntimeGeneration.get(walletId) ?? 0
    const isCurrent = () =>
      !this.isLocked() &&
      this.network === network &&
      this.store.currentWalletId === walletId &&
      !this.purgingWalletIds.has(walletId) &&
      this.walletCores.get(walletId) === core &&
      (this.walletRuntimeGeneration.get(walletId) ?? 0) === generation
    if (
      !core?.hasAccount() ||
      !isCurrent() ||
      signal.aborted ||
      (await this.hasPendingJournal(walletId))
    )
      return

    const debugRequestId = __DEBUG_LOGS__ ? createDebugRequestId('zcash-history') : undefined
    let changed = false
    try {
      for (let slices = 0; slices < 3 && isCurrent() && !signal.aborted; slices++) {
        const result = await traceDebugStage(debugRequestId, 'background-history-slice', () =>
          core.processTransparentHistory(signal)
        )
        if (!result) return
        changed ||= result.walletChanged
        if (!result.pending) return
        if (result.retryAfterMs !== undefined) return result.retryAfterMs
        if (result.state === 'drained' || result.state === 'cancelled') return
        if (result.state !== 'more') return 1_000
      }
      return isCurrent() && !signal.aborted ? 1_000 : undefined
    } finally {
      if (changed && isCurrent()) {
        this.clearWalletSummaryCache(walletId)
        this.clearTransactionHistoryCache(walletId)
        await traceDebugStage(debugRequestId, 'background-history-snapshot', () =>
          core.persistDb(`${network}_${walletId}`, { requireWrite: true, debugRequestId })
        )
        if (refreshProjections && isCurrent() && !signal.aborted) {
          await this.refreshBalances(walletId, { canApply: () => !signal.aborted && isCurrent() })
          await this.refreshWalletTransactionHistoriesFromWasm(walletId, {
            localOnly: true,
            signal
          })
        }
      }
    }
  }

  /**
   * Load cached balances for all accounts in a wallet
   */
  loadAllAccountBalances(walletId: string): Map<string, ZcashBalance> {
    const balanceMap = new Map<string, ZcashBalance>()

    const wallet = this.store.getWallet(walletId)
    if (!wallet) return balanceMap

    const { balances } = this.accountDataStore

    wallet.accounts.forEach(account => {
      const key = buildAccountKey(this.network, walletId, account.id)
      const balance = balances.get(key)
      if (balance) {
        balanceMap.set(account.id, balance)
      }
    })

    return balanceMap
  }

  private async refreshCachedBalancesAfterReady(
    walletId: string,
    accountId: string,
    core: ZcashWalletCore,
    duringSyncReadiness = false,
    allowMissingCache = false
  ): Promise<void> {
    if (
      (!allowMissingCache && this.loadAllAccountBalances(walletId).size === 0) ||
      this.activeSyncWalletIds.has(walletId) ||
      (!duringSyncReadiness && this.isWalletActivelySyncing(walletId))
    ) {
      return
    }

    const runtimeGeneration = this.walletRuntimeGeneration.get(walletId) ?? 0
    const passwordGeneration = this.passwordGeneration
    const network = this.network
    const canApply = () => {
      const selected = this.store.getAccount(walletId, accountId)
      return (
        !!selected &&
        isAccountNetworkEnabled(selected, network, 'zcash') &&
        this.walletCores.get(walletId) === core &&
        this.store.currentWalletId === walletId &&
        this.store.currentAccountId === accountId &&
        !this.purgingWalletIds.has(walletId) &&
        !this.activeSyncWalletIds.has(walletId) &&
        (this.walletRuntimeGeneration.get(walletId) ?? 0) === runtimeGeneration &&
        this.passwordGeneration === passwordGeneration &&
        this.network === network &&
        (duringSyncReadiness || !this.isWalletActivelySyncing(walletId))
      )
    }

    await this.withWalletCoreLock(walletId, async () => {
      if (!canApply() || core.hasAccount()) return
      const account = this.store.getAccount(walletId, accountId)
      if (account) await core.restoreFromDB(account.derivationIndex)
    })

    if (!canApply() || !core.hasAccount()) return
    await this.refreshBalances(walletId, { canApply })
  }

  // Helper to create a wallet item
  private async internalCreateWalletItem(
    seedPhrase: string,
    password: string,
    secretPhraseOrigin: 'created' | 'imported',
    accountName: string,
    walletName?: string,
    shouldReset = false,
    skipInit = false,
    birthdayHeight?: number,
    selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  ): Promise<WalletItem> {
    const walletId = crypto.randomUUID()
    const previousWalletId = this.currentWalletId

    await SecureStorage.saveWalletSeedPhrase(walletId, seedPhrase, password)
    try {
      const core = this.getOrCreateWalletCore(walletId)
      this.currentWalletId = walletId

      let addresses
      let effectiveBirthdayHeight = birthdayHeight || 0

      if (!effectiveBirthdayHeight) {
        if (skipInit) {
          effectiveBirthdayHeight = 0
          logger.log('Using birthday 0 for deferred sync on import', walletId)
        } else {
          try {
            const chainTip = await withRetry(() => core.getLatestBlock(), {
              label: 'getLatestBlock'
            })
            effectiveBirthdayHeight = getSafeNewWalletBirthdayHeight(chainTip)
            logger.log(`Fetched safe new-wallet birthday: ${effectiveBirthdayHeight}`, walletId)
          } catch (e) {
            logger.warn('Failed to get latest block for birthday:', walletId)
          }
        }
      } else if (skipInit) {
        logger.log(`Using provided birthday height: ${effectiveBirthdayHeight}`, walletId)
      }

      if (skipInit) {
        addresses = await core.getAddresses(seedPhrase, this.network)
      } else {
        if (shouldReset) {
          await core.reset()
          await core.initialize()
        }

        logger.log(`Creating account with birthday: ${effectiveBirthdayHeight}`, walletId)
        await withRetry(() => core.createAccount(seedPhrase, 0, effectiveBirthdayHeight), {
          label: 'createAccount'
        })
        addresses = await core.getAddresses()
      }

      const account: AccountData = {
        id: crypto.randomUUID(),
        name: accountName,
        addresses,
        derivationIndex: 0,
        birthdayHeight: effectiveBirthdayHeight,
        ...(secretPhraseOrigin === 'created' ? { requiresExplicitIncognitoSetup: true } : {}),
        ...(selectedNetworkFamilies === undefined
          ? {}
          : {
              networkSelections: {
                mainnet: selectedNetworkFamilies,
                testnet: selectedNetworkFamilies
              }
            }),
        isPinned: false,
        isHidden: false
      }

      return {
        id: walletId,
        name: walletName || 'Wallet 1',
        seedPhraseKey: `seed_${walletId}`,
        secretPhraseOrigin,
        ...(secretPhraseOrigin === 'created' ? { secretPhraseCreationRevision: 1 } : {}),
        accounts: [account],
        createdAt: Date.now(),
        isPinned: false
      }
    } catch (error) {
      await Promise.allSettled([
        SecureStorage.removeWalletSeedPhrase(walletId),
        this.resetWalletCoreSafely(walletId, { discard: true })
      ])
      this.currentWalletId = previousWalletId
      throw error
    }
  }

  private async setPrimaryWalletState(
    wallet: WalletItem,
    password: string,
    startSync = true
  ): Promise<void> {
    this.store.setWallets([wallet])
    this.store.setCurrentAccount(wallet.id, wallet.accounts[0].id)
    this.store.setCurrentNetwork(this.network)

    await rememberSoftwareNearSelectionDecisions(wallet)
    await Promise.all([flushWalletStore(), SecureStorage.saveLastActivityTime()])
    this.setSessionPassword(password)
    this.sessionCredentialWalletId = null

    if (startSync) this.startSyncFor(wallet.id)

    logger.refreshCache(this.store.wallets)
  }

  async generateNewWalletMnemonic(
    wordCount: MnemonicWordCount,
    password?: string
  ): Promise<string[]> {
    const credentialPassword = password ?? this.password
    if (!credentialPassword) throw new Error('Password not set')
    const mnemonic = await generateCanonicalMnemonic(wordCount, credentialPassword)
    if (!(await MnemonicGenerator.validate(mnemonic))) {
      throw new Error('Generated recovery phrase failed Zcash validation')
    }
    return mnemonic.split(' ')
  }

  async createNewWallet(password: string, accountName: string = 'Account 1'): Promise<string> {
    if (!this.isInitialized) {
      throw new Error('Zcash wallet runtime not initialized')
    }
    assertNewPassword(password)

    const seedPhrase = await this.generateNewWalletMnemonic(WALLET_CONFIG.MNEMONIC_LENGTH, password)
    const seedString = seedPhrase.join(' ')

    const wallet = await this.internalCreateWalletItem(
      seedString,
      password,
      'created',
      accountName,
      'Wallet 1',
      true
    )

    await this.setPrimaryWalletState(wallet, password)

    return seedString
  }

  private async selectReimportedAccount(
    seedPhrase: string,
    password: string
  ): Promise<{ walletId: string; accountId: string } | undefined> {
    const passwordGeneration = this.passwordGeneration
    const network = this.store.currentNetwork
    const isSessionCurrent = () =>
      this.passwordGeneration === passwordGeneration && this.store.currentNetwork === network
    await rehydrateWalletStore()
    if (!isSessionCurrent()) throw new Error('Wallet changed or locked. Please try again.')
    for (const wallet of this.store.wallets) {
      if (wallet.keySource !== undefined && wallet.keySource !== 'software') continue
      const existingSeedPhrase = await SecureStorage.loadWalletSeedPhrase(wallet.id, password)
      if (!isSessionCurrent()) throw new Error('Wallet changed or locked. Please try again.')
      if (existingSeedPhrase !== seedPhrase) continue

      const isCurrent = () => isSessionCurrent() && !this.purgingWalletIds.has(wallet.id)
      await this.ensureSingleWalletSyncTarget(wallet.id)
      const accountId = await selectRetainedReimportAccount(wallet, network, isCurrent)
      await rehydrateWalletStore()
      if (
        !isCurrent() ||
        this.store.currentWalletId !== wallet.id ||
        this.store.currentAccountId !== accountId
      ) {
        throw new Error('Wallet changed or locked. Please try again.')
      }
      this.synchronizeActiveWalletFromStore()
      logger.refreshCache(this.store.wallets)
      return { walletId: wallet.id, accountId }
    }
  }

  async importWallet(
    seedPhrase: string,
    password: string,
    accountName: string = 'Account 1',
    birthdayHeight?: number,
    selectedNetworkFamilies?: readonly AccountNetworkFamily[],
    secretPhraseOrigin: 'created' | 'imported' = 'imported'
  ): Promise<string | undefined> {
    if (!this.isInitialized) {
      throw new Error('Zcash wallet runtime not initialized')
    }
    assertNewPassword(password)

    const normalizedSeedPhrase = normalizeSupportedMnemonic(seedPhrase)
    if (!(await MnemonicGenerator.validate(normalizedSeedPhrase))) {
      throw new Error('Invalid seed phrase')
    }

    const reimported = await this.selectReimportedAccount(normalizedSeedPhrase, password)
    if (reimported) return reimported.accountId

    const preImportWalletId = this.store.currentWalletId
    if (preImportWalletId) {
      await this.ensureSingleWalletSyncTarget(preImportWalletId)
    } else {
      this.onSyncAbortRequested?.()
    }

    const wallet = await this.internalCreateWalletItem(
      normalizedSeedPhrase,
      password,
      secretPhraseOrigin,
      accountName,
      'Wallet 1',
      true,
      selectedNetworkFamilies?.includes('zcash') === false, // skipInit
      birthdayHeight,
      selectedNetworkFamilies
    )

    await this.setPrimaryWalletState(wallet, password)
  }

  private async readAuthorizedSeedPhrase(
    walletId: string,
    suppliedPassword?: string
  ): Promise<{ phrase: string; isCurrent: () => boolean }> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error('Wallet is locked or unavailable')
    }
    const passwordGeneration = this.passwordGeneration
    const selectedWalletId = this.store.currentWalletId
    const selectedAccountId = this.store.currentAccountId
    const binding = await credentialSession.getCredentialBinding(walletId)
    const isCurrent = () => {
      const current = this.store.getWallet(walletId)
      return (
        !this.purgingWalletIds.has(walletId) &&
        this.passwordGeneration === passwordGeneration &&
        this.store.currentWalletId === selectedWalletId &&
        this.store.currentAccountId === selectedAccountId &&
        current?.createdAt === wallet.createdAt &&
        current?.seedPhraseKey === wallet.seedPhraseKey &&
        current?.keySource === wallet.keySource
      )
    }
    if (!isCurrent()) throw new Error('Wallet changed or locked. Please try again.')
    const password = suppliedPassword ?? (await credentialSession.getProvisioningPassword())
    if (typeof password !== 'string' || !password) throw new Error('Incorrect password')
    const inspected = await this.inspectWalletCredential(wallet, password)
    if (inspected.status === 'wrong_password') throw new Error('Incorrect password')
    if (inspected.status === 'missing') {
      throw new Error('Could not load seed phrase: credential missing')
    }
    if (inspected.status === 'invalid' || inspected.credential.kind !== 'seed') {
      throw new Error('Failed to load wallet credential: credential invalid')
    }
    const currentBinding = await credentialSession.getCredentialBinding(walletId)
    if (
      !isCurrent() ||
      currentBinding.globalUnlockEpoch !== binding.globalUnlockEpoch ||
      currentBinding.credentialGenerationId !== binding.credentialGenerationId
    ) {
      throw new Error('Wallet changed or locked. Please try again.')
    }
    return {
      phrase: inspected.credential.seedPhrase,
      isCurrent
    }
  }

  async getSeedPhrase(password: string, walletId?: string): Promise<string | null> {
    const targetWalletId = walletId || this.store.currentWalletId
    const wallet = targetWalletId ? this.store.getWallet(targetWalletId) : null
    if (!targetWalletId || !wallet || isZcashHardwareKeySource(wallet.keySource)) {
      return null
    }
    const { phrase } = await this.readAuthorizedSeedPhrase(targetWalletId, password)
    return phrase
  }

  async getHardwarePublicKey(core: ZcashWalletCore, account: AccountData, addressIndex?: 0) {
    const network = this.store.currentNetwork
    if (
      !core.isWatchOnly() ||
      core.accountIndex !== account.derivationIndex ||
      !this.isHardwareWallet(core.walletId)
    ) {
      throw new Error('Hardware account is unavailable')
    }
    const { transparent, transparentAddressIndex } = account.addresses
    const ufvk = await this.exportViewingKey(core.walletId, account.id)
    const keys = deriveZcashViewingKeyIdentities(ufvk, network, {
      transparent,
      transparentAddressIndex:
        transparentAddressIndex ?? (await core.getUnifiedAddresses()).transparentAddressIndex
    })
    return addressIndex === 0 ? keys.legacy : keys.current
  }

  async exportViewingKey(walletId: string, accountId: string, password?: string): Promise<string> {
    const network = this.store.currentNetwork
    const wallet = this.store.getWallet(walletId)
    const account = this.store.getAccount(walletId, accountId)
    if (!wallet || !account || !supportsZcashViewingKeyExport(wallet, account, network)) {
      throw new Error('Zcash viewing key is unavailable for this account and network')
    }

    const epoch = await credentialSession.getUnlockEpoch()
    if (!epoch) throw new Error('Wallet is locked')
    const assertCurrent = async () => {
      const currentEpoch = await credentialSession.getUnlockEpoch()
      const currentWallet = this.store.getWallet(walletId)
      const currentAccount = this.store.getAccount(walletId, accountId)
      if (
        currentEpoch !== epoch ||
        this.store.currentNetwork !== network ||
        this.purgingWalletIds.has(walletId) ||
        currentWallet?.createdAt !== wallet.createdAt ||
        currentWallet?.keySource !== wallet.keySource ||
        currentAccount?.derivationIndex !== account.derivationIndex ||
        !isAccountNetworkEnabled(currentAccount, network, 'zcash')
      ) {
        throw new Error('Wallet account or network changed. Try again.')
      }
    }

    let viewingKey: string
    if (isZcashHardwareKeySource(wallet.keySource)) {
      const credential = await this.inspectWalletCredential(
        wallet,
        password ?? (await credentialSession.getProvisioningPassword()),
        { derivationIndex: account.derivationIndex, network }
      )
      if (credential.status === 'wrong_password') throw new Error('Incorrect password')
      if (credential.status !== 'valid' || credential.credential.kind !== 'hardware') {
        throw new Error('Zcash viewing key is unavailable for this account and network')
      }
      await assertCurrent()
      viewingKey = await forwardKeyringRpcToOffscreen<string>('wallet.exportViewingKey', {
        walletId,
        network,
        ufvk: credential.credential.hw.ufvk
      })
    } else {
      if (password !== undefined) {
        const credential = await this.inspectWalletCredential(wallet, password)
        if (credential.status === 'wrong_password') throw new Error('Incorrect password')
        if (credential.status !== 'valid') throw new Error('Zcash wallet credential is unavailable')
      }
      await assertCurrent()
      viewingKey = await credentialSession.exportZcashViewingKey(
        walletId,
        network,
        account.derivationIndex
      )
    }
    await assertCurrent()
    return viewingKey
  }

  private async loadWalletBackupSeedWords(
    walletId: string
  ): Promise<{ words: string[]; isCurrent: () => boolean }> {
    const { phrase, isCurrent } = await this.readAuthorizedSeedPhrase(walletId).catch(() => {
      throw new Error('Unable to verify this wallet backup. Unlock and view your secret phrase.')
    })
    if (!isCurrent()) {
      throw new Error('Unable to verify this wallet backup. Unlock and view your secret phrase.')
    }
    const words = phrase.trim().split(/\s+/)
    if (words.length < 2) throw new Error('Unable to verify this wallet backup.')
    return { words, isCurrent }
  }

  async getWalletBackupWordIndices(walletId: string): Promise<[number, number]> {
    const { words, isCurrent } = await this.loadWalletBackupSeedWords(walletId)
    const random = new Uint32Array(2)
    crypto.getRandomValues(random)
    const first = random[0] % words.length
    const other = random[1] % (words.length - 1)
    if (!isCurrent()) throw new Error('Wallet changed or locked. Please try again.')
    return [first, other >= first ? other + 1 : other]
  }

  async verifyWalletBackupForRemoval(
    walletId: string,
    verification?: WalletBackupVerification
  ): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) throw new Error('Wallet not found')
    if (isZcashHardwareKeySource(wallet.keySource)) return
    const { words, isCurrent } = await this.loadWalletBackupSeedWords(walletId)
    if (!matchesWalletBackupWords(words, verification)) {
      throw new Error(
        'Backup words do not match this wallet. View your secret phrase and try again.'
      )
    }
    if (!isCurrent()) throw new Error('Wallet changed or locked. Please try again.')
  }

  async confirmWalletBackup(
    walletId: string,
    verification: WalletBackupVerification
  ): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error('Wallet not found')
    }
    if (getWalletsNeedingSecretPhraseBackup([wallet]).length === 0) {
      throw new Error('This wallet does not need backup verification')
    }
    const { words, isCurrent } = await this.loadWalletBackupSeedWords(walletId)
    if (!matchesWalletBackupWords(words, verification)) {
      throw new Error(
        'Backup words do not match this wallet. View your secret phrase and try again.'
      )
    }
    await markWalletBackupVerified(
      walletId,
      wallet.createdAt,
      wallet.seedPhraseKey,
      Date.now(),
      isCurrent
    )
    await rehydrateWalletStore()
  }

  async unlock(
    password: string,
    options?: { skipFailCount?: boolean; allowMissingCredentialRecovery?: boolean }
  ): Promise<{
    success: boolean
    failure?: 'wrong_password' | 'credential_missing' | 'credential_invalid' | 'operation_failed'
    recoveredWalletId?: string
    recoveredAccountId?: string
    isLocked?: boolean
    remainingAttempts?: number
    lockRemainingMs?: number
  }> {
    try {
      const attemptStatus = await SecureStorage.getLoginAttempts()
      if (attemptStatus.isLocked) {
        return {
          success: false,
          isLocked: true,
          remainingAttempts: 0,
          lockRemainingMs: attemptStatus.lockRemainingMs
        }
      }

      if (options?.allowMissingCredentialRecovery) await rehydrateWalletStore()
      let { currentWalletId: storeWalletId, currentAccountId: storeAccountId } = this.store
      let wallet = storeWalletId ? this.store.getWallet(storeWalletId) : undefined
      let inspected = wallet
        ? await this.inspectWalletCredential(wallet, password)
        : ({ status: 'missing' } as const)
      let recovered = false
      if (inspected.status === 'missing' && options?.allowMissingCredentialRecovery) {
        let sawWrongPassword = false
        let sawInvalid = false
        for (const candidate of this.store.wallets) {
          if (candidate.id === storeWalletId) continue
          if (!candidate.accounts[0] || !isAccountProjected(candidate, candidate.accounts[0]))
            continue
          const result = await this.inspectWalletCredential(candidate, password)
          if (result.status === 'valid') {
            wallet = candidate
            storeWalletId = candidate.id
            storeAccountId = candidate.accounts[0]?.id ?? null
            inspected = result
            recovered = true
            break
          }
          sawWrongPassword ||= result.status === 'wrong_password'
          sawInvalid ||= result.status === 'invalid'
        }
        if (inspected.status === 'missing') {
          inspected = {
            status: sawWrongPassword ? 'wrong_password' : sawInvalid ? 'invalid' : 'missing'
          }
        }
      }
      if (inspected.status === 'missing') return { success: false, failure: 'credential_missing' }
      if (inspected.status === 'invalid') return { success: false, failure: 'credential_invalid' }
      if (inspected.status === 'wrong_password') {
        if (options?.skipFailCount) {
          return { success: false, failure: 'wrong_password' }
        }
        const failedResult = await SecureStorage.recordFailedAttempt()
        return {
          success: false,
          failure: 'wrong_password',
          isLocked: failedResult.isLocked,
          remainingAttempts: failedResult.remainingAttempts,
          lockRemainingMs: failedResult.lockRemainingMs
        }
      }

      if (!wallet || !storeWalletId) return { success: false, failure: 'credential_missing' }
      const latestWallet = this.store.getWallet(storeWalletId)
      if (!latestWallet || latestWallet.keySource !== wallet.keySource) {
        return { success: false, failure: 'credential_missing' }
      }
      const currentAccount = storeAccountId
        ? latestWallet.accounts.find(account => account.id === storeAccountId)
        : latestWallet.accounts[0]
      if (!currentAccount) return { success: false, failure: 'credential_invalid' }
      if (
        this.store.currentWalletId !== storeWalletId ||
        this.store.currentAccountId !== currentAccount.id
      ) {
        this.store.setCurrentAccount(storeWalletId, currentAccount.id)
        await flushWalletStore()
      }
      this.currentWalletId = storeWalletId
      const credential = inspected.credential

      await SecureStorage.resetLoginAttempts()
      this.cancelActiveRestore()

      if (!this.walletCore) {
        await this.initialize()
      } else {
        this.walletCore.ensureInitialized(`${this.network}_${storeWalletId}`).catch(error => {
          if (error instanceof WorkerInitializationCancelledError) return
          logger.error(
            `Background WASM initialization failed: ${error instanceof Error ? error.message : String(error)}`,
            this.currentWalletId || undefined,
            undefined,
            error
          )
        })
        logger.log(
          'Reusing existing WebWallet (WASM initializing in background)',
          this.currentWalletId || undefined
        )
      }

      await SecureStorage.saveLastActivityTime()
      this.setSessionPassword(password)
      this.sessionCredentialWalletId = null

      if (!isAccountNetworkEnabled(currentAccount, this.network, 'zcash')) {
        logger.refreshCache(this.store.wallets)
        return {
          success: true,
          ...(recovered
            ? { recoveredWalletId: storeWalletId, recoveredAccountId: currentAccount.id }
            : {})
        }
      }

      // Optimistic Unlock: Do not await WASM heavy operations, allow immediate UI access
      // createAccount runs in background Worker, UI will show cached balance/addresses initially
      const index = currentAccount.derivationIndex
      const restoreAbort = new AbortController()
      this.activeRestoreAbort = restoreAbort
      this.activeRestoreWalletId = storeWalletId
      const { signal } = restoreAbort

      const restorePromise = this.withWalletCoreLock(storeWalletId, async () => {
        if (signal.aborted) return
        const core = this.getOrCreateWalletCore(storeWalletId)
        // Re-check under the lock: a concurrent unlock or the sync readiness
        // path may have already created/restored this account in the same WASM
        // instance. Adopt it instead of issuing a duplicate create.
        if (await core.hasAccountForDerivation(index)) {
          this.bindCredentialToCore(core, credential, index)
          return
        }
        const restored = await core.restoreFromDB(index)
        if (signal.aborted) return
        if (restored) {
          logger.log(
            'Unlock: Wallet restored from DB, skipping creation',
            this.currentWalletId || undefined
          )
          this.bindCredentialToCore(core, credential, index)
          return
        }
        logger.log('Unlock: Creating account in background...', this.currentWalletId || undefined)
        await this.createWasmAccount(storeWalletId, currentAccount, core, credential)
      }).catch(async err => {
        if (signal.aborted) return
        const msg = err instanceof Error ? err.message : String(err)
        if (isRetryableWalletRpcError(msg)) {
          logger.warn(
            'Unlock: wallet RPC deferred, skipping account restore for now',
            this.currentWalletId || undefined
          )
          this.bindCredentialToCore(this.getOrCreateWalletCore(storeWalletId), credential, index)
          return
        }
        if (err.message?.includes('Unsupported proto version')) {
          logger.warn(
            'Version incompatible; snapshot retained for explicit recovery',
            this.currentWalletId || undefined
          )
          if (this.currentWalletId === storeWalletId) {
            await quarantineWalletPersistence({
              key: `${this.network}_${storeWalletId}`,
              network: this.network,
              walletId: storeWalletId,
              reason: 'unsupported-proto-version',
              snapshot: true,
              journal: true
            })
          }
          throw new Error('Wallet recovery data was quarantined; explicit resync is required')
        }
        throw err
      })

      const finishRestore = () => {
        if (this.activeRestoreAbort !== restoreAbort) return
        this.activeRestorePromise = null
        this.activeRestoreAbort = null
        this.activeRestoreWalletId = null
      }
      this.activeRestorePromise = restorePromise.then(finishRestore, finishRestore)

      restorePromise
        .then(async () => {
          if (signal.aborted) return
          logger.log(`Background wallet creation/unlock complete (Index: ${index})`, storeWalletId)

          try {
            const restoredCore = this.walletCores.get(storeWalletId)
            if (restoredCore && this.currentWalletId === storeWalletId) {
              await this.refreshCachedBalancesAfterReady(
                storeWalletId,
                currentAccount.id,
                restoredCore
              )
            }
          } catch {
            logger.warn('Cached balance refresh after unlock failed', storeWalletId)
          }
          if (signal.aborted) return

          try {
            const core = this.walletCores.get(storeWalletId)
            if (!core) return
            const fromMnemonic = await core.getAddresses(undefined, undefined, index)
            if (signal.aborted) return
            logger.log('Refreshed addresses on unlock:', storeWalletId)

            const { currentWalletId: cwid, currentAccountId: caid } = this.store
            if (cwid === storeWalletId && caid === currentAccount.id) {
              const storedAccount = this.store.getAccount(cwid, caid)
              if (storedAccount) {
                const addresses = mergeAccountAddresses(storedAccount.addresses, fromMnemonic)
                if (JSON.stringify(storedAccount.addresses) !== JSON.stringify(addresses)) {
                  logger.log('Updating stored addresses', storeWalletId)
                  this.store.updateAccountInWallets(cwid, caid, { addresses })
                }
              }
            }
          } catch (e) {
            if (signal.aborted) return
            logger.warn('Failed to refresh addresses on unlock:', storeWalletId)
          }

          if (signal.aborted || this.currentWalletId !== storeWalletId) return
          logger.log('Triggering balance sync after unlock', storeWalletId)
          this.requestSync()
        })
        .catch(error => {
          if (signal.aborted) return
          logger.error(
            'Background wallet restore failed; keeping authenticated session',
            storeWalletId,
            undefined,
            error
          )
        })

      logger.refreshCache(this.store.wallets)

      return {
        success: true,
        ...(recovered
          ? { recoveredWalletId: storeWalletId, recoveredAccountId: currentAccount.id }
          : {})
      }
    } catch (error) {
      logger.error('Failed to unlock wallet:', this.currentWalletId || undefined, undefined, error)
      return { success: false, failure: 'operation_failed' }
    }
  }

  async verifyPassword(password: string): Promise<boolean> {
    try {
      const walletId = this.store.currentWalletId
      if (!walletId) return false

      const credential = await this.loadWalletCredential(walletId, password)
      return !!credential
    } catch {
      return false
    }
  }

  private requireMutableSoftwareWallet(walletId: string): WalletItem {
    if (!this.password) {
      throw new Error('Wallet is locked. Please unlock and try again.')
    }
    const wallet = this.store.getWallet(walletId)
    if (!wallet) throw new Error('Wallet not found')
    if (isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error(
        'Hardware wallets cannot derive new accounts. Reconnect the device to import another account.'
      )
    }
    return wallet
  }

  private async collectOccupiedDerivationIndexes(
    walletId: string,
    core: ZcashWalletCore
  ): Promise<{
    readonly metadataIndexes: number[]
    readonly wasmIndexes: (number | null)[]
  }> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) throw new Error('Wallet not found')
    const wasmAccountIds = await core.getAllAccountIds()
    const wasmIndexes = await Promise.all(
      wasmAccountIds.map(accountId => core.getAccountHdIndex(accountId))
    )
    return {
      metadataIndexes: [
        ...wallet.accounts.map(account => account.derivationIndex),
        ...(await getDeletedAccountIndexes(walletId)),
        ...(await getBlockedAccountIndexes(walletId))
      ],
      wasmIndexes
    }
  }

  private async withOccupiedDerivationIndexes<T>(
    walletId: string,
    core: ZcashWalletCore,
    read: (occupied: {
      readonly metadataIndexes: number[]
      readonly wasmIndexes: (number | null)[]
    }) => Promise<T>
  ): Promise<T> {
    const dbKey = `${this.network}_${walletId}`
    await core.ensureInitialized(dbKey)
    try {
      return await read(await this.collectOccupiedDerivationIndexes(walletId, core))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!isWalletDirtyError(message)) throw error
      logger.warn('Wallet dirty before Add Account, reloading from persisted DB', walletId)
      await this.reloadWalletRuntime(walletId, { mode: 'dirty', dbKey })
      return read(await this.collectOccupiedDerivationIndexes(walletId, core))
    }
  }

  private async deriveZcashAddresses(walletId: string, index: number): Promise<AccountAddresses> {
    const accountIndex = softwareAccountPreviewIndexes([index])[0]
    if (accountIndex === undefined) throw new Error('Invalid Zcash account derivation index')
    const seedPhrase = await this.loadSoftwareSeedPhrase(walletId)
    const core = this.getOrCreateWalletCore(walletId)
    return this.withWalletCoreLock(walletId, async () => {
      const dbKey = `${this.network}_${walletId}`
      await core.ensureInitialized(dbKey)
      return core.getAddresses(seedPhrase, this.network, accountIndex)
    })
  }

  private async loadSoftwareSeedPhrase(walletId: string): Promise<string> {
    this.requireMutableSoftwareWallet(walletId)
    const password = this.password
    if (!password) throw new Error('Wallet is locked. Please unlock and try again.')
    const seedPhrase = await SecureStorage.loadWalletSeedPhrase(walletId, password)
    if (!seedPhrase) throw new Error('Could not load seed phrase')
    return seedPhrase
  }

  async readSoftwareAccountDraft(walletId: string): Promise<{
    readonly derivationIndex: number
    readonly occupiedIndexes: readonly number[]
  }> {
    this.requireMutableSoftwareWallet(walletId)
    const core = this.getOrCreateWalletCore(walletId)
    return this.withWalletCoreLock(walletId, () =>
      this.withOccupiedDerivationIndexes(walletId, core, async occupied => {
        const occupiedIndexes = usableSoftwareAccountIndexes(
          occupied.metadataIndexes,
          occupied.wasmIndexes
        )
        return {
          derivationIndex: selectNextZcashAccountIndex(
            occupied.metadataIndexes,
            occupied.wasmIndexes
          ),
          occupiedIndexes
        }
      })
    )
  }

  async previewSoftwareAccountAtIndex(
    walletId: string,
    derivationIndex: number
  ): Promise<{ derivationIndex: number; transparentAddress: string }> {
    const addresses = await this.deriveZcashAddresses(walletId, derivationIndex)
    if (!addresses.transparent) throw new Error('Unable to derive Zcash transparent address')
    return { derivationIndex, transparentAddress: addresses.transparent }
  }

  async previewZcashUnifiedAddresses(
    walletId: string,
    indexes: readonly number[]
  ): Promise<readonly { readonly index: number; readonly address: string }[]> {
    const accountIndexes = softwareAccountPreviewIndexes(indexes)
    const seedPhrase = await this.loadSoftwareSeedPhrase(walletId)
    const core = this.getOrCreateWalletCore(walletId)
    return this.withWalletCoreLock(walletId, async () => {
      const dbKey = `${this.network}_${walletId}`
      await core.ensureInitialized(dbKey)
      const rows: { index: number; address: string }[] = []
      for (const index of accountIndexes) {
        const addresses = await core.getAddresses(seedPhrase, this.network, index)
        // WASM names the shielded unified receiver `unified`. `fullUnified` covers a seed that only returned the combined receiver.
        const unified = addresses.shielded || addresses.fullUnified
        if (!unified) throw new Error('Unable to derive Zcash unified address')
        rows.push({ index, address: unified })
      }
      return rows
    })
  }

  async previewNextSoftwareAccount(walletId: string): Promise<{
    derivationIndex: number
    transparentAddress: string
  }> {
    const seedPhrase = await this.loadSoftwareSeedPhrase(walletId)
    const core = this.getOrCreateWalletCore(walletId)

    return this.withWalletCoreLock(walletId, async () => {
      const dbKey = `${this.network}_${walletId}`
      await core.ensureInitialized(dbKey)
      const occupied = await this.collectOccupiedDerivationIndexes(walletId, core)
      const derivationIndex = selectNextZcashAccountIndex(
        occupied.metadataIndexes,
        occupied.wasmIndexes
      )
      const addresses = await core.getAddresses(seedPhrase, this.network, derivationIndex)
      return { derivationIndex, transparentAddress: addresses.transparent }
    })
  }

  async addNewAccountAuthoritatively(
    walletId: string,
    accountName?: string,
    options: {
      readonly birthdayHeight?: number
      readonly expectedDerivationIndex?: number
    } = {}
  ): Promise<string> {
    this.requireMutableSoftwareWallet(walletId)

    if (
      options.birthdayHeight !== undefined &&
      (!Number.isSafeInteger(options.birthdayHeight) ||
        options.birthdayHeight < getFullZcashRecoveryBirthdayHeight(this.network))
    ) {
      throw new Error('Invalid Zcash birthday height')
    }

    const seedPhrase = await this.loadSoftwareSeedPhrase(walletId)
    const core = this.getOrCreateWalletCore(walletId)

    await this.ensureSingleWalletSyncTarget(walletId)

    let newAccountId = ''

    await this.withWalletCoreLock(walletId, async () => {
      const nextIndex = await this.withOccupiedDerivationIndexes(walletId, core, async occupied => {
        if (options.expectedDerivationIndex === undefined) {
          return selectNextZcashAccountIndex(occupied.metadataIndexes, occupied.wasmIndexes)
        }
        if (!isSoftwareAccountIndex(options.expectedDerivationIndex)) {
          throw new Error('Invalid Zcash account derivation index')
        }
        const occupiedIndexes = usableSoftwareAccountIndexes(
          occupied.metadataIndexes,
          occupied.wasmIndexes
        )
        if (occupiedIndexes.includes(options.expectedDerivationIndex)) {
          throw new Error('Account list changed. Please retry account setup.')
        }
        return options.expectedDerivationIndex
      })
      const name = accountName
        ? normalizeAccountName(accountName)
        : `Account_${nextIndex}_${Date.now()}`
      const addresses = await core.getAddresses(seedPhrase, this.network, nextIndex)

      let birthdayHeight = options.birthdayHeight ?? 0
      if (options.birthdayHeight === undefined) {
        try {
          birthdayHeight = getSafeNewWalletBirthdayHeight(await core.getLatestBlock())
        } catch {
          logger.warn('Failed to get latest block for new account:', walletId)
          birthdayHeight = this.store.getWallet(walletId)?.accounts[0]?.birthdayHeight || 0
        }
      }

      await core.createAccount(seedPhrase, nextIndex, birthdayHeight)

      const account: AccountData = {
        id: crypto.randomUUID(),
        name: name,
        addresses,
        derivationIndex: nextIndex,
        birthdayHeight,
        requiresExplicitIncognitoSetup: true,
        isPinned: false,
        isHidden: false
      }

      newAccountId = account.id

      this.store.updateWallet(walletId, w => ({
        ...w,
        accounts: [...w.accounts, account]
      }))

      logger.log(
        `New account added (derivation ${account.derivationIndex}) and successfully registered to WASM DB.`,
        walletId,
        account.id
      )
    })

    await flushWalletStore()

    return newAccountId
  }

  private registeredSwitchTarget(walletId: string, accountId: string) {
    const current = this.store.currentAccountId
    if (!current || this.store.currentWalletId !== walletId || this.currentWalletId !== walletId)
      return null
    const core = this.getReadyAccountCore(walletId, current)
    const source = this.getAccountMapping(walletId, current)
    const target = this.store.getAccount(walletId, accountId)
    const mapping = this.getAccountMapping(walletId, accountId)
    if (
      !core ||
      !target ||
      !mapping ||
      !source ||
      source.wasmAccountId !== core.accountId ||
      source.hdIndex !== core.accountIndex ||
      mapping.hdIndex !== target.derivationIndex ||
      !isAccountNetworkEnabled(target, this.network, 'zcash') ||
      this.reloadMutexByWallet.has(walletId) ||
      this.purgingWalletIds.has(walletId)
    )
      return null
    return { core, mapping }
  }

  canSwitchDuringSync(walletId: string, accountId: string): boolean {
    return (
      this.isWalletSyncing(walletId) && this.registeredSwitchTarget(walletId, accountId) !== null
    )
  }

  async switchAccountAuthoritatively(walletId: string, accountId: string): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) {
      throw new Error('Wallet not found')
    }

    const account = wallet.accounts.find(a => a.id === accountId)
    if (!account) {
      throw new Error('Account not found')
    }

    if (this.isWalletSyncing(walletId)) {
      const target = this.registeredSwitchTarget(walletId, accountId)
      if (target) {
        target.core.accountId = target.mapping.wasmAccountId
        target.core.accountIndex = target.mapping.hdIndex
      }
    }

    this.store.setCurrentAccount(walletId, accountId)
    this.currentWalletId = walletId

    await flushWalletStore()

    logger.refreshCache(this.store.wallets)
  }

  async rotateShieldedReceiveAddress(
    walletId?: string,
    accountId?: string
  ): Promise<AccountAddresses> {
    if (!this.password) {
      throw new Error('Wallet is locked')
    }

    const wid = walletId || this.store.currentWalletId
    const aid = accountId || this.store.currentAccountId
    if (!wid || !aid) {
      throw new Error('No account selected')
    }

    const account = this.store.getAccount(wid, aid)
    if (!account) {
      throw new Error('Account not found')
    }

    await this.ensureWalletCoreAccount(wid, aid)
    await this.waitForAccountReady()

    let updatedAddresses: AccountAddresses = account.addresses

    await this.withWalletCoreLock(wid, async () => {
      const core = this.getOrCreateWalletCore(wid)
      if (!core.hasAccount()) {
        throw new Error('Account not ready')
      }

      const nextShielded = await core.getNextShieldedAddress()
      updatedAddresses = {
        ...account.addresses,
        ...nextShielded
      }

      const existingHistory = account.networkShieldedReceiveAddressHistory?.[this.network]
      const shieldedAddressHistory = mergeShieldedReceiveAddressHistory(existingHistory, [
        shieldedReceiveAddress(account.addresses),
        shieldedReceiveAddress(updatedAddresses)
      ])

      await this.persistWalletDb(wid)
      this.store.updateAccountInWallets(wid, aid, {
        addresses: updatedAddresses,
        networkShieldedReceiveAddressHistory: {
          ...account.networkShieldedReceiveAddressHistory,
          [this.network]: shieldedAddressHistory
        }
      })
      logger.log('Rotated shielded receive address', wid, aid)
    })

    this.requestSync()
    return updatedAddresses
  }

  async setShieldedReceiveAddress(
    walletId: string,
    accountId: string,
    shielded: string
  ): Promise<AccountAddresses> {
    const account = this.store.getAccount(walletId, accountId)
    if (!account) throw new Error('Account not found')
    const addresses = selectShieldedReceiveAddress(account, this.network, shielded)
    this.store.updateAccountInWallets(walletId, accountId, { addresses })
    await flushWalletStore()
    return addresses
  }

  private async registerMissingAccount(
    walletId: string,
    account: AccountData,
    core: ZcashWalletCore,
    credential: WalletCredential
  ): Promise<void> {
    const storedBirthday = account.birthdayHeight || 0
    logger.log(
      `Registering missing account (derivation ${account.derivationIndex}, birthday ${storedBirthday})`,
      walletId,
      account.id
    )
    await this.createWasmAccount(walletId, account, core, credential)

    if (!storedBirthday || storedBirthday <= 0) {
      await this.persistBirthdayFromWasm(walletId, account.id, core)
    }
  }

  private async persistBirthdayFromWasm(
    walletId: string,
    accountId: string,
    core: ZcashWalletCore
  ): Promise<number> {
    const wasmAccountId = core.accountId
    if (wasmAccountId == null) return 0

    try {
      const effectiveBirthday = await core.getAccountBirthday(wasmAccountId)
      if (effectiveBirthday && effectiveBirthday > 0) {
        this.store.updateAccountInWallets(walletId, accountId, {
          birthdayHeight: effectiveBirthday
        })
        logger.log(
          `Persisted effective birthday ${effectiveBirthday} for account`,
          walletId,
          accountId
        )
        return effectiveBirthday
      }
    } catch {
      logger.warn('Failed to read account birthday from WASM', walletId, accountId)
    }
    return 0
  }

  async lock(): Promise<void> {
    logger.log(`lock() called, isLocked: ${this.isLocked()}`)

    this.beginLock()

    const syncingWalletIds = [...this.activeSyncWalletIds]
    for (const walletId of syncingWalletIds) {
      this.abortSyncForWallet(walletId)
      await signalSyncAbort(walletId).catch(() => {})
    }

    // Let an aborted scan finish its journal/snapshot work before invalidating
    // the runtime that owns it. A timed-out scan is still force-locked below.
    for (const walletId of syncingWalletIds) {
      await this.waitForSyncIdle(walletId, 30_000)
    }

    this.clearRuntimeCaches()

    for (const core of this.walletCores.values()) {
      core.invalidateRuntime()
    }

    await Promise.all([
      SecureStorage.clearLegacySessionPasswordArtifacts(),
      SecureStorage.clearLastActivityTime()
    ])

    logger.clearCache()

    logger.log('Lock completed, session data cleared')
  }

  isLocked(): boolean {
    return this.password === null && this.sessionCredentialWalletId === null
  }

  beginLock(): void {
    this.setSessionPassword(null)
    this.sessionCredentialWalletId = null
    this.cancelActiveRestore(undefined, true)
  }

  getNetwork(): Network {
    return this.network
  }

  getSessionPassword(): string | null {
    return this.password
  }

  /**
   * Derives public Zcash metadata for another network without initializing its
   * wallet database. The mnemonic remains inside the active credential path.
   */
  async deriveSoftwareWalletAddresses(
    walletId: string,
    network: Network
  ): Promise<Readonly<Record<string, AccountAddresses>>> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
      throw new Error('Software Wallet not found')
    }
    const credential = this.password
      ? await this.loadWalletCredential(walletId, this.password)
      : ({ kind: 'session' } as const)
    if (!credential || credential.kind === 'hardware') {
      throw new Error('Wallet credential is unavailable')
    }
    if (credential.kind === 'session' && network === this.network) {
      throw new Error('Cross-network public derivation requires a distinct network')
    }

    const derived: Record<string, AccountAddresses> = {}
    for (const account of wallet.accounts) {
      if (credential.kind === 'seed') {
        derived[account.id] = await this.getOrCreateWalletCore(walletId).getAddresses(
          credential.seedPhrase,
          network,
          account.derivationIndex
        )
      } else {
        const addresses = await getWorkerClient(walletId).getSessionAddresses(
          account.derivationIndex,
          network
        )
        derived[account.id] = mapWasmAccountAddresses(addresses)
      }
    }
    return Object.freeze(derived)
  }

  establishProvisioningPasswordForEmptyRetainedInventory(password: string): void {
    if (this.store.wallets.length !== 0) {
      throw new Error('Retained Wallet inventory is not empty')
    }
    if (
      typeof password !== 'string' ||
      password.length === 0 ||
      new TextEncoder().encode(password).byteLength > 1024 * 1024
    ) {
      throw new Error('Invalid Wallet provisioning password')
    }
    this.setSessionPassword(password)
    this.sessionCredentialWalletId = null
  }

  private hasSessionCredentialFor(walletId: string): boolean {
    return this.sessionCredentialWalletId === walletId
  }

  needsSyncCredential(walletId: string): boolean {
    return this.password === null && !this.hasSessionCredentialFor(walletId)
  }

  private async restoreHardwareFromCredentialSession(
    wallet: WalletItem,
    account: AccountData
  ): Promise<boolean> {
    const generation = this.passwordGeneration
    const network = this.network
    const { currentWalletId, currentAccountId } = this.store
    const epoch = await credentialSession.getUnlockEpoch()
    if (epoch === null) return false
    const password = await credentialSession.getProvisioningPassword()
    const inspected = await this.inspectWalletCredential(wallet, password)
    if (inspected.status !== 'valid' || inspected.credential.kind !== 'hardware') {
      throw new Error('Hardware Wallet credential is unavailable')
    }
    const currentEpoch = await credentialSession.getUnlockEpoch()
    const currentWallet = this.store.getWallet(wallet.id)
    if (
      currentEpoch !== epoch ||
      this.passwordGeneration !== generation ||
      this.network !== network ||
      this.store.currentWalletId !== currentWalletId ||
      this.store.currentAccountId !== currentAccountId ||
      currentWallet?.keySource !== wallet.keySource ||
      currentWallet?.createdAt !== wallet.createdAt ||
      !currentWallet.accounts.some(candidate => candidate.id === account.id)
    ) {
      return false
    }

    // Hardware has no software capsule to bind. Recover its encrypted UFVK
    // through the attested global session, entirely inside Background.
    this.cancelActiveRestore()
    this.setSessionPassword(password)
    this.sessionCredentialWalletId = null
    this.currentWalletId = wallet.id
    await this.ensureWalletCoreAccount(wallet.id, account.id)
    return this.passwordGeneration === generation + 1 && !this.isLocked()
  }

  /**
   * Restore after Background memory loss using the attested Offscreen session.
   * Software credentials must already be bound directly to the Zcash Worker.
   */
  async restoreFromCredentialSession(walletId: string, accountId?: string): Promise<boolean> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) return false

    const account = accountId
      ? wallet.accounts.find(candidate => candidate.id === accountId)
      : wallet.accounts.find(candidate => candidate.id === this.store.currentAccountId) ||
        wallet.accounts[0]
    if (!account || !isAccountProjected(wallet, account)) return false
    if (isZcashHardwareKeySource(wallet.keySource)) {
      return this.restoreHardwareFromCredentialSession(wallet, account)
    }

    this.cancelActiveRestore()
    for (const [otherWalletId, otherCore] of this.walletCores) {
      if (otherWalletId !== walletId && otherCore.isSessionCredentialReady()) {
        otherCore.clearSession()
      }
    }
    // A core restore retry does not revoke the still-attested keyring credential.
    if (
      this.password !== null ||
      (this.sessionCredentialWalletId !== null && this.sessionCredentialWalletId !== walletId)
    ) {
      this.setSessionPassword(null)
    }
    this.sessionCredentialWalletId = walletId
    this.currentWalletId = walletId

    try {
      await this.withWalletCoreLock(walletId, async () => {
        const core = this.getOrCreateWalletCore(walletId)
        const dbKey = `${this.network}_${walletId}`
        await core.ensureInitialized(dbKey)

        if (!(await core.hasAccountForDerivation(account.derivationIndex))) {
          const restored = await core.restoreFromDB(account.derivationIndex)
          if (!restored) {
            try {
              await core.createAccountFromSession(
                account.derivationIndex,
                account.birthdayHeight || 0
              )
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              if (!isAccountAlreadyExistsError(message)) throw error
              const adopted = await core.restoreFromDB(account.derivationIndex)
              if (!adopted) throw error
            }
            if (!account.birthdayHeight) {
              await this.persistBirthdayFromWasm(walletId, account.id, core)
            }
          }
        }

        core.setSessionCredential(account.derivationIndex)
        if (core.accountId !== null) {
          this.setAccountMapping(walletId, account.id, core.accountId, account.derivationIndex)
        }

        const derived = await core.getAddresses(undefined, this.network, account.derivationIndex)
        const addresses = mergeAccountAddresses(account.addresses, derived)
        if (JSON.stringify(addresses) !== JSON.stringify(account.addresses)) {
          this.store.updateAccountInWallets(walletId, account.id, { addresses })
          await flushWalletStore()
        }
      })
      logger.refreshCache(this.store.wallets)
      return true
    } catch (error) {
      if (this.sessionCredentialWalletId === walletId) {
        this.sessionCredentialWalletId = null
      }
      this.walletCores.get(walletId)?.clearSession()
      throw error
    }
  }

  async prepareDAppAccount(walletId: string, accountId: string): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    const account = wallet?.accounts.find(item => item.id === accountId)
    if (!wallet || !account || !isAccountNetworkEnabled(account, this.network, 'zcash')) {
      throw new Error('The authorized Zcash account is unavailable')
    }
    if (!(await credentialSession.hasUnlockSession())) throw new Error('Wallet is locked')
    await this.initialize()
    if (this.password === null && !this.hasSessionCredentialFor(walletId)) {
      if (
        !isZcashHardwareKeySource(wallet.keySource) &&
        !(await credentialSession.bindZcashCredential(walletId))
      ) {
        throw new Error('Wallet credential is not available in the active session')
      }
      if (!(await this.restoreFromCredentialSession(walletId, accountId))) {
        throw new Error('The authorized Zcash account could not be restored')
      }
    }
    await this.ensureWalletCoreAccount(walletId, accountId)
  }

  getCurrentAccount(): AccountData | null {
    const { currentWalletId, currentAccountId } = this.store
    if (!currentWalletId || !currentAccountId) return null
    return this.store.getAccount(currentWalletId, currentAccountId) || null
  }

  async getBlockByTime(time: number): Promise<number> {
    return lightwalletd(getNetworkConfig(this.network)).getBlockHeightByTime(time)
  }

  async getBlockTime(
    height: number,
    signal?: AbortSignal,
    rpc = getNetworkConfig(this.network)
  ): Promise<number> {
    return lightwalletd(rpc, { signal }).getBlockTime(height)
  }

  async getFeeQuote(): Promise<FeeQuote> {
    const core = await this.getWalletCore()
    return core.getFeeQuote()
  }

  private async resolveNu8PaymentSource(
    walletId: string,
    accountId: string,
    request: Nu8PaymentSource
  ): Promise<number | undefined> {
    const network = this.network
    if (!(await ensureBonsaiEnabled(network)) || network !== this.network) {
      throw new Error('Quantum-Safe is unavailable on this network.')
    }
    const wallet = this.store.getWallet(walletId)
    const account = this.store.getAccount(walletId, accountId)
    if (
      !wallet ||
      !account ||
      wallet.privateKeyScope ||
      (wallet.keySource ?? 'software') !== 'software'
    ) {
      throw new Error('NU8 payments require a supported software wallet.')
    }
    const projection = this.accountDataStore.getBalance(network, walletId, accountId)?.bonsaiAccount
    const addresses = account.networkAddresses?.[network] ?? account.addresses
    return resolveNu8PaymentReceiver(request, addresses, projection)
  }

  async authorizeNu8Payment(input: {
    walletId: string
    accountId: string
    record: Transaction
    txType?: TransactionType
    send?: SendTransactionParams
    review?: Nu8PaymentReview
    feeQuoteId?: string
    marginalFeeZats?: number
  }): Promise<{
    binding: Nu8PaymentBinding
    execution: NonNullable<RPCSchema['transaction.send']['request']['nu8']>
    submissionDeadline?: number
  }> {
    const { walletId, accountId, record, txType, send, review, feeQuoteId, marginalFeeZats } = input
    if (!send || !review || txType !== record.type) throw new Error('Invalid NU8 payment request.')
    const { fundingSource, to, memo } = send
    if (!fundingSource || memo) throw new Error('Invalid NU8 payment.')
    const binding = {
      network: this.network,
      walletId,
      accountId,
      to,
      fundingSource,
      amountZats: parseDisplayUnitAmount(send.amount, ZEC_DECIMALS),
      review,
      quoteBinding: record.quoteBinding,
      feeQuoteId,
      marginalFeeZats
    }
    if (binding.amountZats === '0') throw new Error('Invalid NU8 payment amount.')
    if (!matchesNu8PaymentRecord(record, binding)) {
      throw new Error('NU8 payment does not match the reviewed transaction.')
    }
    const receiverIndex = await this.resolveNu8PaymentSource(walletId, accountId, {
      ...review,
      to,
      fundingSource
    })
    const quote = binding.quoteBinding
    let submissionDeadline: number | undefined
    if (
      quote &&
      receiverIndex !== undefined &&
      (feeQuoteId !== undefined || marginalFeeZats !== undefined)
    ) {
      throw new Error('Invalid Bonsai payment fee review.')
    }
    if (quote?.provider === 'rhea-cross-chain-dex') {
      const service = createBackgroundRheaSwapService()
      if (!service || !quote.quoteHandle) {
        throw new Error('Invalid RHEA payment request.')
      }
      const { request, scope } = await service.readQuoteSecurityContext(quote.quoteHandle)
      if (
        scope?.walletId !== walletId ||
        scope.accountId !== accountId ||
        request.recipient !== quote.recipient ||
        (scope.purpose === 'public-private-send' && quote.userAction !== 'transfer')
      ) {
        throw new Error('RHEA payment does not match the reviewed quote.')
      }
      submissionDeadline = await readRheaZcashTransferDeadline(
        quote,
        to,
        send.amount,
        fundingSource,
        review.sourceAddress
      )
      if (submissionDeadline === undefined) throw new Error('RHEA Swap quote is unavailable.')
    }
    return {
      binding,
      submissionDeadline,
      execution:
        receiverIndex === undefined
          ? {
              kind: 'native',
              max: review.max,
              approvedQuoteId: this.nativeQuotes.assertApproved(binding)
            }
          : {
              kind: 'bonsai',
              receiverIndex,
              sourceAddress: review.sourceAddress,
              quoteId: review.quoteId,
              max: review.max
            }
    }
  }

  async prepareNu8Send(
    walletId: string,
    accountId: string,
    catchUp: (height: number) => Promise<SyncOutcome['status']>,
    isCurrent: () => boolean
  ) {
    const network = this.network
    const config = getNetworkConfig(network)
    const pool = getZcashRpcPoolKey(config)
    const matchesScope = () =>
      isCurrent() &&
      this.network === network &&
      getZcashRpcPoolKey(getNetworkConfig(network)) === pool &&
      this.store.currentWalletId === walletId &&
      this.store.currentAccountId === accountId
    const signal = AbortSignal.timeout(30_000)
    const tip = await lightwalletd(config, { signal })
      .getLatestBlockHeight()
      .catch(() => null)
    const ready =
      tip !== null &&
      matchesScope() &&
      (this.getWalletScannedHeight(walletId) >= tip ||
        (await waitForSharedPromise(catchUp(tip), signal).catch(() => 'failed')) === 'completed')
    return () => {
      if (!ready || !matchesScope() || this.getWalletScannedHeight(walletId) < tip) {
        throw new ZcashSyncRequiredError()
      }
    }
  }

  async runPaymentQuoteWithCatchUp<Quote>(
    estimate: (assertRetryScope?: () => void) => Promise<Quote>,
    catchUp: (
      network: Network,
      walletId: string,
      accountId: string,
      requiredHeight: number
    ) => Promise<SyncOutcome['status']>
  ): Promise<Quote> {
    const { currentWalletId: walletId, currentAccountId: accountId, currentNetwork } = this.store
    const network = this.network
    const session = this.passwordGeneration
    const pool = getZcashRpcPoolKey(getNetworkConfig(network))
    const height = walletId ? this.getWalletScannedHeight(walletId) : 0
    const isCurrent = () => {
      const state = this.store
      return (
        this.network === network &&
        state.currentNetwork === network &&
        state.currentWalletId === walletId &&
        state.currentAccountId === accountId &&
        this.passwordGeneration === session &&
        !this.isLocked() &&
        getZcashRpcPoolKey(getNetworkConfig(network)) === pool
      )
    }
    try {
      return await estimate()
    } catch (error) {
      const failure = bonsaiQueryFailure(error)
      if (
        !failure ||
        !walletId ||
        !accountId ||
        currentNetwork !== network ||
        height <= 0 ||
        !isCurrent()
      ) {
        throw error
      }
      if (failure === 'activation-unknown') {
        const outcome = await waitForSharedPromise(
          catchUp(network, walletId, accountId, height + 1),
          AbortSignal.timeout(30_000)
        ).catch(() => 'failed')
        if (
          outcome !== 'completed' ||
          !isCurrent() ||
          this.getWalletScannedHeight(walletId) <= height
        ) {
          throw error
        }
      }
      const assertRetryScope = () => {
        if (!isCurrent()) throw error
      }
      const quote = await estimate(assertRetryScope)
      assertRetryScope()
      return quote
    }
  }

  async estimatePayment(
    walletId: string,
    accountId: string,
    preparedCore: ZcashWalletCore,
    request: PaymentEstimateRequest
  ) {
    const maximum = request.type === 'ESTIMATE_ZCASH_MAX_TRANSFER'
    if (request.fundingSource === 'bonsai') {
      const receiverIndex = await this.resolveNu8PaymentSource(walletId, accountId, {
        ...request,
        intent: 'payment'
      })
      if (receiverIndex === undefined) throw new Error('Bonsai source is unavailable.')
      const quote = await preparedCore.quoteBonsaiTransfer(
        receiverIndex,
        request.to,
        maximum ? undefined : parseDisplayUnitAmount(request.amount, ZEC_DECIMALS)
      )
      return maximum ? { ...quote, maxAmountZats: quote.amountZats } : quote
    }
    const { to, memo, marginalFeeZats, fundingSource, debugRequestId, feeQuoteId, sourceAddress } =
      request
    const intent = request.intent ?? 'payment'
    if (sourceAddress !== undefined) {
      if (memo) throw new Error('NU8 payments do not support a memo.')
      await this.resolveNu8PaymentSource(walletId, accountId, {
        to,
        fundingSource,
        sourceAddress,
        intent
      })
    } else if (request.intent !== undefined) {
      throw new Error('NU8 payment source is unavailable.')
    }
    const network = this.network
    const nu8 = sourceAddress === undefined ? undefined : true
    const bindQuote = <Quote extends QuotedFeeEstimate & Pick<MaxTransferEstimate, 'quoteId'>>(
      quote: Quote,
      amountZats: string
    ) => {
      if (sourceAddress === undefined) return quote
      return this.nativeQuotes.bindEstimate(quote, {
        network,
        walletId,
        accountId,
        to,
        fundingSource,
        amountZats,
        review: { intent, sourceAddress, max: maximum }
      })
    }
    if (maximum) {
      const quote = await this.estimateMaxTransferFor(
        walletId,
        accountId,
        to,
        memo,
        marginalFeeZats,
        fundingSource,
        debugRequestId,
        feeQuoteId,
        nu8
      )
      return bindQuote(quote, quote.maxAmountZats)
    }
    const { estimate } = await this.runSpendabilityEstimate(
      walletId,
      accountId,
      debugRequestId,
      'background-worker-fee-roundtrip',
      core =>
        core.estimateTransferFee(
          to,
          request.amount,
          memo,
          marginalFeeZats,
          fundingSource,
          debugRequestId,
          feeQuoteId,
          nu8
        )
    )
    return bindQuote(estimate, parseDisplayUnitAmount(request.amount, ZEC_DECIMALS))
  }

  async estimateMaxTransferFor(
    walletId: string,
    accountId: string,
    to: string,
    memo: string | undefined,
    marginalFeeZats: number | undefined,
    fundingSource: FundingSource = 'shielded',
    debugRequestId?: string,
    feeQuoteId?: string,
    nu8?: true
  ): Promise<MaxTransferEstimate> {
    const runtimeGeneration = this.walletRuntimeGeneration.get(walletId) ?? 0
    const passwordGeneration = this.passwordGeneration
    const network = this.network
    const { estimate, core } = await this.runSpendabilityEstimate(
      walletId,
      accountId,
      debugRequestId,
      'background-worker-maximum-roundtrip',
      core =>
        core.estimateMaxTransfer(
          to,
          memo,
          marginalFeeZats,
          fundingSource,
          debugRequestId,
          feeQuoteId,
          nu8
        )
    )

    const stillCurrent =
      this.walletCores.get(walletId) === core &&
      this.store.currentWalletId === walletId &&
      this.store.currentAccountId === accountId &&
      this.network === network &&
      this.passwordGeneration === passwordGeneration &&
      (this.walletRuntimeGeneration.get(walletId) ?? 0) === runtimeGeneration
    if (stillCurrent) {
      const cached = this.accountDataStore.getBalance(network, walletId, accountId)
      const confirmedZats = safeBig(cached?.confirmed?.[fundingSource] ?? '0').mul(
        10 ** ZEC_DECIMALS
      )
      const estimatedSourceZats = safeBig(estimate.maxAmountZats).plus(estimate.feeZats)
      if (estimatedSourceZats.gt(confirmedZats)) {
        await this.refreshCachedBalancesAfterReady(walletId, accountId, core, false, true).catch(
          () => {
            logger.warn('Cached balance refresh after Max estimate failed', walletId, accountId)
          }
        )
      }
    }
    return estimate
  }

  private async runSpendabilityEstimate<T>(
    walletId: string,
    accountId: string,
    debugRequestId: string | undefined,
    roundtripStage: string,
    estimateOnCore: (core: ZcashWalletCore) => Promise<T>
  ): Promise<{ estimate: T; core: ZcashWalletCore }> {
    const measure = <Result>(stage: string, operation: () => Promise<Result>): Promise<Result> =>
      debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
    const result = await runWithSpendabilityRecovery({
      operation: async () => {
        const core = await measure('background-get-wallet-core', () =>
          this.getWalletCore(walletId, accountId)
        )
        return { core, estimate: await measure(roundtripStage, () => estimateOnCore(core)) }
      },
      isMetadataError: isSpendabilityMetadataError,
      isSyncing: () => this.isWalletSyncActiveAcrossContexts(walletId),
      waitForSyncIdle: () => this.waitForWalletSyncIdleAcrossContexts(walletId, 30_000),
      recover: () => this.recoverSpendabilityMetadata(walletId, accountId)
    })
    this.spendabilityRecoveryAttemptedWalletIds.delete(walletId)
    return result
  }

  private async recoverSpendabilityMetadata(walletId: string, accountId: string): Promise<void> {
    const inFlight = this.spendabilityRecoveryByWallet.get(walletId)
    if (inFlight) return inFlight
    const recovery = runSpendabilitySnapshotRefresh({
      hasAttempted: () => this.spendabilityRecoveryAttemptedWalletIds.has(walletId),
      hasPersistedSnapshot: () => {
        const wallet = this.store.getWallet(walletId)
        if (!wallet?.accounts.some(account => account.id === accountId)) {
          throw new Error('No wallet data found')
        }
        return hasWalletDb(`${this.network}_${walletId}`)
      },
      markAttempted: () => this.spendabilityRecoveryAttemptedWalletIds.add(walletId),
      clearAttempt: () => this.spendabilityRecoveryAttemptedWalletIds.delete(walletId),
      reloadPersistedSnapshot: async () => {
        logger.warn('Reloading persisted snapshot for spendability recovery', walletId, accountId)
        await this.reloadWalletRuntime(walletId, {
          mode: 'spendability',
          dbKey: `${this.network}_${walletId}`,
          recreateWorker: true
        })
      },
      startCatchUpSync: () => this.startSyncFor(walletId)
    })

    this.spendabilityRecoveryByWallet.set(walletId, recovery)
    try {
      await recovery
    } finally {
      if (this.spendabilityRecoveryByWallet.get(walletId) === recovery) {
        this.spendabilityRecoveryByWallet.delete(walletId)
      }
    }
  }

  /** Estimate shielding fee for the current account at a quoted marginal rate. */
  async estimateShieldFee(
    marginalFeeZats?: number,
    feeQuoteId?: string
  ): Promise<QuotedFeeEstimate> {
    const core = await this.getWalletCore()
    return core.estimateShieldFee(marginalFeeZats, feeQuoteId)
  }

  /**
   * Resolves birthday height from store, WASM, or chain tip fallback.
   * May persist a WASM-derived birthday back to the store.
   */
  async resolveBirthdayHeight(
    walletId: string,
    accountId: string
  ): Promise<ResolvedBirthdayHeight> {
    const account = this.store.getAccount(walletId, accountId)
    if (!account) return { height: 0, source: 'none' }
    if (account.birthdayHeight && account.birthdayHeight > 0) {
      return { height: account.birthdayHeight, source: 'stored' }
    }

    if (this.password) {
      try {
        await this.ensureWalletCoreAccount(walletId, accountId)

        const updated = this.store.getAccount(walletId, accountId)
        if (updated?.birthdayHeight && updated.birthdayHeight > 0) {
          return { height: updated.birthdayHeight, source: 'wasm' }
        }

        const core = this.walletCores.get(walletId)
        if (core) {
          const fromWasm = await this.persistBirthdayFromWasm(walletId, accountId, core)
          if (fromWasm > 0) {
            return { height: fromWasm, source: 'wasm' }
          }
        }
      } catch {
        logger.warn('Failed to resolve birthday from WASM', walletId, accountId)
      }
    }

    try {
      const heightCore = this.getOrCreateWalletCore(`__height_query_${this.network}`)
      await heightCore.ensureInitialized()
      const height = getSafeNewWalletBirthdayHeight(await heightCore.getLatestBlock())
      return { height, source: 'fallback' }
    } catch {
      return { height: 0, source: 'none' }
    }
  }

  async resolveNewZcashBirthdayHeight(): Promise<number> {
    const cachedChainTip = selectCachedChainTipHeight(
      this.store.wallets.flatMap(wallet => {
        const state = this.accountDataStore.getWalletSyncState(this.network, wallet.id)
        return [state.latestHeight, state.currentHeight]
      })
    )
    if (cachedChainTip !== null) return getSafeNewWalletBirthdayHeight(cachedChainTip)
    const core = this.getOrCreateWalletCore(`__height_query_${this.network}`)
    await core.ensureInitialized()
    const chainTip = await withTimeout(
      core.getLatestBlock(),
      OPTIONAL_NEW_WALLET_CHAIN_TIP_TIMEOUT_MS,
      'new Zcash account chain tip'
    )
    const validatedTip = selectCachedChainTipHeight([chainTip])
    if (validatedTip === null) throw new Error('Unable to load the Zcash chain height')
    return getSafeNewWalletBirthdayHeight(validatedTip)
  }

  private async resolveWasmAccountId(
    walletId: string,
    accountId: string,
    core: ZcashWalletCore
  ): Promise<number | null> {
    const account = this.store.getAccount(walletId, accountId)
    if (!account) return null

    const cached = this.getAccountMapping(walletId, accountId)
    if (cached?.hdIndex === account.derivationIndex) {
      return cached.wasmAccountId
    }

    const wasmAccountIds = await core.getAllAccountIds()
    for (const wasmAccountId of wasmAccountIds) {
      const hdIndex = await core.getAccountHdIndex(wasmAccountId)
      if (hdIndex !== account.derivationIndex) continue
      this.setAccountMapping(walletId, accountId, wasmAccountId, account.derivationIndex)
      return wasmAccountId
    }

    return null
  }

  async getTransactionHistory(
    walletId?: string,
    accountId?: string
  ): Promise<WasmTransactionEntry[]> {
    const wid = walletId || this.currentWalletId
    if (!wid) return []

    const aid =
      accountId ||
      (wid === this.store.currentWalletId
        ? this.store.currentAccountId
        : this.store.getWallet(wid)?.accounts[0]?.id)
    if (!aid) return []
    const account = this.store.getAccount(wid, aid)
    if (!account || !isAccountNetworkEnabled(account, this.network, 'zcash')) return []

    const cacheKey = this.transactionHistoryCacheKey(wid, aid)
    if (this.isWalletActivelySyncing(wid)) {
      return this.wasmTxHistoryCache.get(cacheKey) ?? []
    }

    const core = this.walletCores.get(wid)
    if (!core?.hasAccount()) {
      return this.wasmTxHistoryCache.get(cacheKey) ?? []
    }

    try {
      const wasmAccountId = await this.resolveWasmAccountId(wid, aid, core)
      if (wasmAccountId == null) return []
      const entries = await core.getTransactionHistory(wasmAccountId)
      this.wasmTxHistoryCache.set(cacheKey, entries)
      return entries
    } catch {
      logger.warn('getTransactionHistory failed:', wid, aid)
      return this.wasmTxHistoryCache.get(cacheKey) ?? []
    }
  }

  async refreshTransactionHistoryFromWasm(
    walletId: string,
    accountId: string,
    options?: { localOnly?: boolean; canApply?: () => boolean; signal?: AbortSignal }
  ): Promise<void> {
    if (options?.signal?.aborted || this.isWalletActivelySyncing(walletId)) return
    const core = this.walletCores.get(walletId)
    if (!core?.hasAccount()) return

    const account = this.store.getAccount(walletId, accountId)
    if (!account || !isAccountNetworkEnabled(account, this.network, 'zcash')) return

    const network = this.network
    const historyScope = `${network}:${walletId}:${accountId}`
    const runtimeGeneration = this.walletRuntimeGeneration.get(walletId) ?? 0
    const revision = (this.historyRefreshRevisions.get(historyScope) ?? 0) + 1
    this.historyRefreshRevisions.set(historyScope, revision)
    const canApplyStatus = () =>
      !options?.signal?.aborted &&
      (options?.canApply?.() ?? true) &&
      this.network === network &&
      this.walletCores.get(walletId) === core &&
      (this.walletRuntimeGeneration.get(walletId) ?? 0) === runtimeGeneration &&
      this.historyRefreshRevisions.get(historyScope) === revision &&
      !!this.store.getAccount(walletId, accountId)

    try {
      const wasmAccountId = await this.resolveWasmAccountId(walletId, accountId, core)
      if (wasmAccountId == null || !canApplyStatus()) return

      const entries = await core.getTransactionHistory(wasmAccountId)
      if (!canApplyStatus()) return
      const cacheKey = this.transactionHistoryCacheKey(walletId, accountId)
      this.wasmTxHistoryCache.set(cacheKey, entries)
      const accountKey = buildAccountKey(this.network, walletId, accountId)
      const syncState = this.accountDataStore.getWalletSyncState(this.network, walletId)
      const chainTip = getZcashConfirmationHeight(syncState)
      const wasmTransactions = entries.map(entry =>
        wasmEntryToTransaction(entry, account, this.network, chainTip, syncState.currentHeight)
      )
      const confirmationHints = new Map<string, number>()
      for (const transaction of wasmTransactions) {
        if (transaction.confirmations == null) continue
        const txHash = normalizeTxHash(transaction.txHash)
        const previous = confirmationHints.get(txHash) ?? 0
        confirmationHints.set(txHash, Math.max(previous, transaction.confirmations))
      }
      let transparentReceiveTransactions: Transaction[] = []
      let transparentHistoryFailed = false

      if (!canApplyStatus()) return
      if (!options?.localOnly) {
        try {
          const receipts = fetchTransparentReceiveTransactions(account, network, {
            baseUrl: getNetworkConfig(network).nodeRpcUrl,
            cacheKey: accountKey,
            confirmationHints
          })
          transparentReceiveTransactions = await (options?.signal
            ? waitForSharedPromise(receipts, options.signal)
            : receipts)
        } catch {
          if (!canApplyStatus()) return
          transparentHistoryFailed = true
          logger.warn('transparent receive history fetch failed', walletId, accountId)
        }
      }

      if (!canApplyStatus()) return
      const { transactions: persistedTransactions, newWasmTransactionCount } =
        await writeLocalActivity(
          'legacy-zcash',
          accountKey,
          {
            kind: 'history',
            wasm: wasmTransactions,
            scannedHeight: syncState.currentHeight,
            receipts: transparentReceiveTransactions,
            addresses: account.addresses
          },
          { isActive: canApplyStatus }
        )
      if (!canApplyStatus()) return
      if (!options?.localOnly) {
        if (transparentHistoryFailed) this.historyRefreshFailures.add(historyScope)
        else this.historyRefreshFailures.delete(historyScope)
      }
      void reconcileMempoolReceives({ network, walletId, accountId }, persistedTransactions, {
        scan: { height: syncState.currentHeight, isActive: canApplyStatus }
      }).catch(() => {})
      chrome.runtime
        .sendMessage({
          type: 'TRANSACTION_UPDATED',
          accountKey,
          transactionId: 'wasm-history',
          count: newWasmTransactionCount + transparentReceiveTransactions.length
        })
        .catch(() => {})
      // Recipient lookup must not delay publishing restored history.
      void this.recipientRecovery.recover(this.network, walletId, accountId).catch(() => {
        logger.warn('transaction recipient recovery failed', walletId, accountId)
      })
    } catch {
      if (canApplyStatus()) {
        this.historyRefreshFailures.add(historyScope)
        void chrome.runtime
          .sendMessage({
            type: 'TRANSACTION_UPDATED',
            accountKey: buildAccountKey(network, walletId, accountId),
            transactionId: 'wasm-history'
          })
          .catch(() => {})
      }
      logger.warn('refreshTransactionHistoryFromWasm failed', walletId, accountId)
    }
  }

  async refreshWalletTransactionHistoriesFromWasm(
    walletId: string,
    options?: { signal?: AbortSignal; localOnly?: boolean }
  ): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) return

    for (const account of wallet.accounts) {
      if (options?.signal?.aborted) return
      await this.refreshTransactionHistoryFromWasm(walletId, account.id, {
        localOnly: options?.localOnly,
        signal: options?.signal
      })
    }
  }

  async waitForAccountReady(timeoutMs = 30000): Promise<void> {
    if (!this.activeRestorePromise) {
      return
    }

    logger.log('Waiting for account ready...', this.currentWalletId || undefined)
    const startTime = Date.now()

    while (this.activeRestorePromise) {
      if (Date.now() - startTime > timeoutMs) {
        logger.error('Wait for account ready failed: timeout', this.currentWalletId || undefined)
        throw new Error('Account initialization timeout')
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    logger.log('Account ready', this.currentWalletId || undefined)
  }

  async waitForWalletReady(
    walletId: string,
    timeoutMs = WALLET_CONFIG.SYNC.INIT_READY_TIMEOUT_MS
  ): Promise<boolean> {
    const startTime = Date.now()
    const remaining = () => Math.max(0, timeoutMs - (Date.now() - startTime))

    if (this.activeRestorePromise) {
      try {
        await this.waitForAccountReady(remaining())
      } catch {
        return false
      }
    }

    const client = getWorkerClient(walletId)
    const { isInitialized, isLoading } = client.getInitStatus()
    if (isInitialized || !isLoading) {
      return true
    }

    return client.waitForInitialized(remaining())
  }

  abortSyncForWallet(walletId: string): void {
    this.accountDataStore.setWalletSyncStateFor(this.network, walletId, {
      isSyncing: false,
      etaMs: null
    })
    this.updateSyncProgressForWallet(walletId, {
      isSyncing: false,
      syncProgress: 0,
      etaMs: null
    })
  }

  getWalletScannedHeight(walletId: string): number {
    return this.accountDataStore.getWalletSyncState(this.network, walletId).currentHeight ?? 0
  }

  async getWalletCore(
    walletId?: string,
    accountId?: string,
    timeoutMs: number = 20000
  ): Promise<ZcashWalletCore> {
    await this.waitForAccountReady(timeoutMs)

    const targetWalletId = walletId || this.currentWalletId
    if (!targetWalletId) throw new Error('Wallet not initialized')

    const core = this.getOrCreateWalletCore(targetWalletId)

    let targetAccountId = accountId
    if (!targetAccountId) {
      targetAccountId = this.store.currentAccountId || undefined
    }

    if (targetAccountId) {
      const account = this.store.getAccount(targetWalletId, targetAccountId)
      if (!account) throw new Error('Account not found')

      if (await core.hasAccountForDerivation(account.derivationIndex)) {
        if (!core.isReady() && !this.isLocked()) {
          await this.restoreSessionToCore(targetWalletId, core, account.derivationIndex)
        }
        return core
      }

      await this.ensureWalletCoreAccount(targetWalletId, targetAccountId)
      if (!(await core.hasAccountForDerivation(account.derivationIndex))) {
        throw new Error('Active Zcash account could not be restored')
      }
    }

    return core
  }

  getReadyAccountCore(walletId: string, accountId: string): ZcashWalletCore | null {
    const account = this.store.getAccount(walletId, accountId)
    const core = this.walletCores.get(walletId)
    if (
      this.isLocked() ||
      this.network !== this.store.currentNetwork ||
      (this.password === null && !this.hasSessionCredentialFor(walletId)) ||
      this.activeRestorePromise !== null ||
      this.walletCoreLocks.has(walletId) ||
      !account ||
      !isAccountNetworkEnabled(account, this.network, 'zcash') ||
      !core?.hasWasmInitialized() ||
      !core.isReady() ||
      core.accountIndex !== account.derivationIndex
    ) {
      return null
    }
    // Account identity was established during restore; rechecking it through
    // wallet.getAccountHdIndex is a soft read rejected throughout active sync.
    return core
  }

  /**
   * Ensure all accounts in the wallet are registered in WASM
   * Ensures every plugin account exists in WASM before sync or balance refresh.
   */
  async ensureAllAccountsRegistered(walletId: string): Promise<void> {
    if (this.isLocked()) return

    const wallet = this.store.getWallet(walletId)
    const enabledAccounts = wallet?.accounts.filter(account =>
      isAccountNetworkEnabled(account, this.network, 'zcash')
    )
    if (!wallet || !enabledAccounts?.length) return

    const core = this.getOrCreateWalletCore(walletId)
    const dbKey = `${this.network}_${walletId}`
    await core.ensureInitialized(dbKey)

    const credential = this.password
      ? await this.loadWalletCredential(walletId, this.password)
      : null
    if (!credential && !this.hasSessionCredentialFor(walletId)) return

    const missingAccounts: AccountData[] = []
    this.clearAccountMappingCache(walletId)
    for (const account of enabledAccounts) {
      try {
        const restored = await core.restoreFromDB(account.derivationIndex)
        if (!restored) {
          missingAccounts.push(account)
        } else if (core.accountId !== null) {
          this.setAccountMapping(walletId, account.id, core.accountId, account.derivationIndex)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (isRetryableWalletRpcError(msg)) {
          logger.warn('ensureAllAccountsRegistered: deferring', walletId)
          return
        }
        throw e
      }
    }

    if (missingAccounts.length > 0) {
      logger.log(
        `Found ${missingAccounts.length} missing accounts in WASM, registering...`,
        walletId
      )
      for (const account of missingAccounts) {
        if (credential) {
          await this.createWasmAccount(walletId, account, core, credential)
        } else {
          await core.createAccountFromSession(account.derivationIndex, account.birthdayHeight || 0)
          if (!account.birthdayHeight) {
            await this.persistBirthdayFromWasm(walletId, account.id, core)
          }
        }
        if (core.accountId !== null) {
          this.setAccountMapping(walletId, account.id, core.accountId, account.derivationIndex)
        }
        logger.log(
          `Registered account (derivation ${account.derivationIndex})`,
          walletId,
          account.id
        )
      }
    }

    const firstAccount =
      enabledAccounts.find(account => account.id === this.store.currentAccountId) ??
      enabledAccounts[0]
    if (firstAccount && !(await core.hasAccountForDerivation(firstAccount.derivationIndex))) {
      // Credential binding changes the derivation index, but does not select the WASM account.
      const restored = await core.restoreFromDB(firstAccount.derivationIndex)
      if (!restored) throw new Error('Active Zcash account could not be restored')
      if (credential) {
        this.bindCredentialToCore(core, credential, firstAccount.derivationIndex)
      } else {
        core.setSessionCredential(firstAccount.derivationIndex)
      }
    }
  }

  private async reloadPersistedWalletIfInterrupted(
    walletId: string,
    accountId: string
  ): Promise<void> {
    const job = await syncJobStore.get(walletId, this.network).catch(() => null)
    const pendingJournal = await this.hasPendingJournal(walletId)
    if (job?.status !== 'interrupted' && !pendingJournal) {
      return
    }

    logger.log(
      'Interrupted sync or pending journal; reloading wallet from persisted DB',
      walletId,
      accountId
    )
    const dbKey = `${this.network}_${walletId}`
    await this.reloadWalletRuntime(walletId, { mode: 'interrupted', dbKey })
    await clearSyncAbort(walletId).catch(() => {})
  }

  async ensureWalletReadyForSync(
    walletId: string,
    accountId: string,
    refreshCachedBalance = false
  ): Promise<void> {
    const dbKey = `${this.network}_${walletId}`
    const core = this.getOrCreateWalletCore(walletId)
    const quarantine = await getWalletPersistenceQuarantine(dbKey)
    if (quarantine) return

    await this.reloadPersistedWalletIfInterrupted(walletId, accountId)
    try {
      await core.ensureInitialized(dbKey)
      await core.getAllAccountIds()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (isWalletDirtyError(msg)) {
        logger.warn('Wallet dirty before sync, reloading from persisted DB', walletId, accountId)
        const dbKey = `${this.network}_${walletId}`
        await this.reloadWalletRuntime(walletId, { mode: 'dirty', dbKey })
      } else {
        throw e
      }
    }
    await this.ensureAllAccountsRegistered(walletId)
    await this.ensureWalletCoreAccount(walletId, accountId)
    if (refreshCachedBalance) {
      await this.refreshCachedBalancesAfterReady(walletId, accountId, core, true)
    }
  }

  async purgeWalletRemnants(walletId: string): Promise<void> {
    await this.purgeWalletData(walletId)
  }

  private async purgeWalletData(walletId: string): Promise<void> {
    // Tombstone first: blocks any in-flight sync checkpoint from persisting the
    // wallet DB back after we delete it (the resurrection race on mid-sync delete).
    this.purgingWalletIds.add(walletId)
    this.clearPersistedScanHeight(walletId, 'mainnet')
    this.clearPersistedScanHeight(walletId, 'testnet')
    this.recipientRecovery.cancel(walletId)
    this.automaticResyncAttemptedWalletIds.delete(walletId)
    this.spendabilityRecoveryAttemptedWalletIds.delete(walletId)
    this.spendabilityRecoveryByWallet.delete(walletId)
    this.onSyncAbortRequested?.(walletId)
    await signalSyncAbort(walletId)
    await chrome.runtime
      .sendMessage({ type: 'RECONCILE_WALLET_STATE', walletId, all: true })
      .catch(() => {})
    await this.waitForSyncIdle(walletId, 30_000)
    if (this.isWalletActivelySyncing(walletId)) {
      throw new Error('Wallet sync is still running. Please try again.')
    }
    await this.resetWalletCoreSafely(walletId, { discard: true })
    this.clearRuntimeCaches(walletId)
    this.walletRuntimeGeneration.delete(walletId)
    await deleteWalletRecords('mainnet', walletId)
    await deleteWalletRecords('testnet', walletId)
    await syncJobStore.remove(walletId, 'mainnet')
    await syncJobStore.remove(walletId, 'testnet')
  }

  private async restoreSessionToCore(
    walletId: string,
    core: ZcashWalletCore,
    derivationIndex: number
  ): Promise<void> {
    if (this.password) {
      const credential = await this.loadWalletCredential(walletId, this.password)
      if (credential) {
        this.bindCredentialToCore(core, credential, derivationIndex)
        logger.log('Restored session credential for wallet', walletId)
      }
      return
    }
    if (this.hasSessionCredentialFor(walletId)) {
      core.setSessionCredential(derivationIndex)
      logger.log('Restored Worker-bound credential session for wallet', walletId)
    }
  }

  async ensureWalletCoreAccount(walletId?: string, accountId?: string): Promise<void> {
    const wid = walletId || this.currentWalletId
    if (!wid) return

    await this.withWalletCoreLock(wid, async () => {
      const core = this.getOrCreateWalletCore(wid)

      let account: AccountData | null = null
      if (accountId) {
        account = this.store.getAccount(wid, accountId) || null
      } else if (wid === this.store.currentWalletId) {
        account = this.getCurrentAccount()
      } else {
        const wallet = this.store.getWallet(wid)
        account = wallet?.accounts[0] || null
      }
      if (!account) return
      if (!isAccountNetworkEnabled(account, this.network, 'zcash')) return

      if (await core.hasAccountForDerivation(account.derivationIndex)) {
        if (!core.isReady() && !this.isLocked()) {
          await this.restoreSessionToCore(wid, core, account.derivationIndex)
        }
        if (core.accountId != null) {
          this.setAccountMapping(wid, account.id, core.accountId, account.derivationIndex)
        }
        return
      }

      const dbKey = `${this.network}_${wid}`
      if (!core.hasWasmInitialized()) {
        await core.ensureInitialized(dbKey)
      }

      let restored = false
      try {
        restored = await core.restoreFromDB(account.derivationIndex)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (isRetryableWalletRpcError(msg)) {
          logger.warn('ensureWalletCoreAccount: deferring', wid, account.id)
          return
        }
        throw e
      }
      if (restored) {
        logger.log(
          `ensureWalletCoreAccount: restored derivation ${account.derivationIndex}`,
          wid,
          account.id
        )
        await this.restoreSessionToCore(wid, core, account.derivationIndex)
        if (core.accountId != null) {
          this.setAccountMapping(wid, account.id, core.accountId, account.derivationIndex)
        }
        return
      }

      if (this.isLocked()) {
        logger.warn(
          'ensureWalletCoreAccount: account missing from DB but wallet is locked',
          wid,
          account.id
        )
        return
      }

      if (this.hasSessionCredentialFor(wid)) {
        logger.warn(
          'ensureWalletCoreAccount: registering from Worker-bound session',
          wid,
          account.id
        )
        try {
          await core.createAccountFromSession(account.derivationIndex, account.birthdayHeight || 0)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (!isAccountAlreadyExistsError(message)) throw error
          const adopted = await core.restoreFromDB(account.derivationIndex)
          if (!adopted) throw error
        }
        if (!account.birthdayHeight) {
          await this.persistBirthdayFromWasm(wid, account.id, core)
        }
        if (core.accountId !== null) {
          this.setAccountMapping(wid, account.id, core.accountId, account.derivationIndex)
        }
        return
      }

      const existingIds = await core.getAllAccountIds()
      if (existingIds.length > 0) {
        const retryRestore = await core.restoreFromDB(account.derivationIndex)
        if (retryRestore) {
          if (core.accountId != null) {
            this.setAccountMapping(wid, account.id, core.accountId, account.derivationIndex)
          }
          return
        }
        logger.warn(
          'ensureWalletCoreAccount: WASM has accounts but derivation not matched; mark dirty',
          wid,
          account.id
        )
        await core.markDirty().catch(() => {})
        return
      }

      const password = this.password
      if (!password) return
      const credential = await this.loadWalletCredential(wid, password)
      if (!credential) {
        logger.warn(
          'ensureWalletCoreAccount: failed to load credential for missing account',
          wid,
          account.id
        )
        return
      }

      logger.warn('ensureWalletCoreAccount: account not in DB, registering now', wid, account.id)
      await this.registerMissingAccount(wid, account, core, credential)
    })
  }

  async resetWalletDataAuthoritatively(walletIds: readonly string[] = []): Promise<void> {
    this.cancelActiveRestore(undefined, true)
    const metadataWalletIds = new Set([
      ...walletIds,
      ...this.store.wallets.map(wallet => wallet.id)
    ])
    for (const walletId of metadataWalletIds) {
      await this.purgeWalletData(walletId)
    }

    for (const walletId of [...this.walletCores.keys()]) {
      await this.resetWalletCoreSafely(walletId, { discard: true })
    }
    await deleteAllWalletData()

    await resetWalletStoreMetadata()

    const localStorage = await chrome.storage.local.get(null)
    const credentialKeys = Object.keys(localStorage).filter(
      key => key.startsWith('seed_') || key.startsWith('hw_')
    )
    if (credentialKeys.length > 0) {
      await chrome.storage.local.remove(credentialKeys)
    }

    this.accountDataStore.reset()
    await Promise.all([
      flushAccountDataStore({ reset: true }),
      chrome.storage.local.remove(['walletData', 'legacy_wallet_data_migration_v1']),
      SecureStorage.resetLoginAttempts(),
      SecureStorage.clearLegacySessionPasswordArtifacts(),
      SecureStorage.clearLastActivityTime()
    ])

    this.walletCores.clear()
    this.walletCoreLastUsed.clear()
    this.walletCoreLocks.clear()
    this.reloadMutexByWallet.clear()
    this.activeSyncWalletIds.clear()
    this.walletRuntimeGeneration.clear()
    this.automaticResyncAttemptedWalletIds.clear()
    this.spendabilityRecoveryAttemptedWalletIds.clear()
    this.spendabilityRecoveryByWallet.clear()
    this.purgingWalletIds.clear()
    this.clearRuntimeCaches()
    this.setSessionPassword(null)
    this.sessionCredentialWalletId = null
    this.currentWalletId = null
    this.isInitialized = false
  }

  /** Rebuilds only the selected wallet's Zcash WASM persistence and Zcash sync state. */
  async resyncZcashWallet(
    walletId: string,
    accountId: string,
    birthdayHeight: number,
    options?: { automatic?: boolean }
  ): Promise<void> {
    if (!this.password) {
      throw new Error('Wallet not unlocked')
    }

    const wallet = this.store.getWallet(walletId)
    if (!wallet) throw new Error('No wallet data found')
    const account = wallet.accounts.find(a => a.id === accountId)
    if (!account) throw new Error('Account not found')
    if (!options?.automatic && walletId !== this.store.currentWalletId) {
      throw new Error('Switch to this wallet before resyncing Zcash')
    }

    if (!isValidZcashBirthdayHeight(birthdayHeight)) {
      throw new Error('Invalid Zcash birthday height. Choose a positive whole-number block height.')
    }

    const credential = await this.loadWalletCredential(walletId, this.password)
    if (!credential) throw new Error('Failed to load wallet credential')

    if (!options?.automatic) {
      this.automaticResyncAttemptedWalletIds.delete(walletId)
    }

    logger.log('Zcash resync: aborting ongoing sync and resetting worker...', walletId, accountId)
    this.cancelActiveRestore(walletId)
    await this.ensureSingleWalletSyncTarget(walletId)
    this.clearRuntimeCaches(walletId)

    this.clearPersistedScanHeight(walletId, this.network)
    await deleteWalletPersistenceAndQuarantine(
      `${this.network}_${walletId}`,
      this.network,
      walletId
    )
    await syncJobStore.remove(walletId, this.network).catch(() => {})

    const dbKey = `${this.network}_${walletId}`
    await this.reloadWalletRuntime(walletId, { mode: 'resync', dbKey, resetWallet: true })

    const core = this.getOrCreateWalletCore(walletId)

    logger.log(
      `Zcash resync: recreating all accounts with birthday heights: ${wallet.accounts
        .map(acc => `${acc.derivationIndex}:${birthdayHeight}`)
        .join(', ')}`,
      walletId,
      accountId
    )

    const ZERO_BALANCE: ZcashBalance = zeroZcashBalance()

    for (const acc of wallet.accounts) {
      await this.createWasmAccount(walletId, { ...acc, birthdayHeight }, core, credential)

      if (acc.birthdayHeight !== birthdayHeight) {
        this.store.updateAccountInWallets(walletId, acc.id, { birthdayHeight })
      }

      this.setBalanceFor(walletId, acc.id, ZERO_BALANCE)
      this.broadcastBalanceUpdate(walletId, acc.id, ZERO_BALANCE)

      logger.log(
        `Zcash resync: reset account ${acc.id.slice(0, 6)} (derivation ${acc.derivationIndex}, birthday ${birthdayHeight})`,
        walletId,
        acc.id
      )
    }

    if (!(await core.restoreFromDB(account.derivationIndex))) {
      throw new Error('Active Zcash account could not be restored after resync')
    }
    this.bindCredentialToCore(core, credential, account.derivationIndex)

    logger.log('Zcash resync: triggering wallet sync...', walletId, accountId)
    await this.persistWalletDb(walletId).catch(err => {
      logger.warn(`Resync: initial snapshot persist failed: ${err?.message || err}`, walletId)
    })
    this.startSyncFor(walletId, { currentHeight: 0, latestHeight: 0 })
  }

  async addNewWallet(
    seedPhrase: string,
    walletName?: string,
    accountName: string = 'Account 1',
    selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  ): Promise<{ walletId: string; seedPhrase: string }> {
    if (!this.password) {
      throw new Error('Password not set')
    }

    if (!this.isInitialized) {
      throw new Error('Zcash wallet runtime not initialized')
    }

    const seedString = normalizeSupportedMnemonic(seedPhrase)
    if (!(await MnemonicGenerator.validate(seedString))) {
      throw new Error('Invalid seed phrase')
    }

    for (const existingWallet of this.store.wallets) {
      if (isZcashHardwareKeySource(existingWallet.keySource)) continue
      const existingSeedPhrase = await SecureStorage.loadWalletSeedPhrase(
        existingWallet.id,
        this.password
      )
      if (existingSeedPhrase === seedString) {
        await this.switchWallet(existingWallet.id)
        return { walletId: existingWallet.id, seedPhrase: seedString }
      }
    }

    let birthdayHeight: number | undefined
    if (selectedNetworkFamilies?.includes('zcash') !== false) {
      const cachedChainTip = selectCachedChainTipHeight(
        this.store.wallets.flatMap(wallet => {
          const syncState = this.accountDataStore.getWalletSyncState(this.network, wallet.id)
          return [syncState.latestHeight, syncState.currentHeight]
        })
      )
      birthdayHeight = getSafeNewWalletBirthdayHeight(cachedChainTip)
      if (cachedChainTip) {
        logger.log(`Using cached safe birthday for new wallet: ${birthdayHeight}`)
      } else {
        try {
          const heightCore = this.getOrCreateWalletCore(`__height_query_${this.network}`)
          await heightCore.ensureInitialized()
          const queriedChainTip = await withTimeout(
            heightCore.getLatestBlock(),
            OPTIONAL_NEW_WALLET_CHAIN_TIP_TIMEOUT_MS,
            'new wallet chain tip'
          )
          const validatedChainTip = selectCachedChainTipHeight([queriedChainTip])
          if (validatedChainTip === null) {
            throw new Error('Invalid chain tip for new wallet birthday')
          }
          birthdayHeight = getSafeNewWalletBirthdayHeight(validatedChainTip)
          logger.log(`Using latest safe birthday for new wallet: ${birthdayHeight}`)
        } catch {
          logger.warn('Failed to get latest block for new wallet birthday')
        }
      }
    }

    const wallet = await this.internalCreateWalletItem(
      seedString,
      this.password,
      'created',
      accountName,
      walletName || `Wallet ${Date.now()}`,
      false, // shouldReset (ignored if skipInit)
      true, // skipInit
      birthdayHeight,
      selectedNetworkFamilies
    )

    await this.addWalletToList(wallet)

    return { walletId: wallet.id, seedPhrase: seedString }
  }

  async findMatchingUnlockedMnemonic(
    seedPhrase: string
  ): Promise<{ readonly walletId: string; readonly walletName: string } | undefined> {
    if (!this.password || !this.isInitialized) return undefined
    const normalizedSeedPhrase = normalizeSupportedMnemonic(seedPhrase)
    if (!(await MnemonicGenerator.validate(normalizedSeedPhrase))) return undefined
    const password = this.password
    const passwordGeneration = this.passwordGeneration
    await rehydrateWalletStore()
    if (passwordGeneration !== this.passwordGeneration) {
      throw new Error('Wallet changed or locked. Please try again.')
    }
    for (const wallet of this.store.wallets) {
      if (wallet.keySource !== undefined && wallet.keySource !== 'software') continue
      const existingSeedPhrase = await SecureStorage.loadWalletSeedPhrase(wallet.id, password)
      if (passwordGeneration !== this.passwordGeneration) {
        throw new Error('Wallet changed or locked. Please try again.')
      }
      if (existingSeedPhrase === normalizedSeedPhrase) {
        const walletName = wallet.name.trim()
        const displayName = formatWalletName(
          { id: wallet.id, name: walletName.length > 0 ? walletName : wallet.id },
          this.store.wallets
        )
        return {
          walletId: wallet.id,
          walletName: displayName
        }
      }
    }
    return undefined
  }

  async addImportedWallet(
    seedPhrase: string,
    walletName?: string,
    birthdayHeight?: number,
    accountName: string = 'Account 1',
    selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  ): Promise<{ walletId: string; reimportedAccountId?: string }> {
    const password = this.password
    const passwordGeneration = this.passwordGeneration
    if (!password) {
      throw new Error('Wallet is locked. Please unlock and try again.')
    }

    if (!this.isInitialized) {
      throw new Error('Zcash wallet runtime not initialized')
    }

    const normalizedSeedPhrase = normalizeSupportedMnemonic(seedPhrase)
    if (!(await MnemonicGenerator.validate(normalizedSeedPhrase))) {
      throw new Error('Invalid seed phrase')
    }

    if (passwordGeneration !== this.passwordGeneration) {
      throw new Error('Wallet changed or locked. Please try again.')
    }
    const reimported = await this.selectReimportedAccount(normalizedSeedPhrase, password)
    if (reimported)
      return { walletId: reimported.walletId, reimportedAccountId: reimported.accountId }

    const preImportWalletId = this.store.currentWalletId
    if (preImportWalletId) {
      await this.ensureSingleWalletSyncTarget(preImportWalletId)
    } else {
      this.onSyncAbortRequested?.()
    }

    const wallet = await this.internalCreateWalletItem(
      normalizedSeedPhrase,
      password,
      'imported',
      accountName,
      walletName || `Wallet ${Date.now()}`,
      false, // shouldReset (ignored if skipInit)
      true, // skipInit
      birthdayHeight,
      selectedNetworkFamilies
    )

    await this.addWalletToList(wallet)

    return { walletId: wallet.id }
  }

  private async addWalletToList(wallet: WalletItem): Promise<void> {
    this.store.addWallet(wallet)

    if (!this.store.currentWalletId) {
      this.store.setCurrentAccount(wallet.id, wallet.accounts[0].id)
    }
    await rememberSoftwareNearSelectionDecisions(wallet)
    await flushWalletStore()
  }

  /**
   * Create a watch-only wallet from a hardware-exported UFVK.
   * The UFVK payload is encrypted with the wallet password; the WASM account
   * is registered immediately so addresses/balance work like a software wallet.
   */
  async createHardwareWallet(params: {
    name: string
    ufvk: string
    seedFingerprintHex: string
    accountHdIndex: number
    keySource?: 'keystone' | 'ledger'
    deviceModel?: string
    deviceName?: string
    birthdayHeight?: number
    existingLedgerWalletId?: string
    existingLedgerAccountId?: string
    /** Required when creating the very first wallet (onboarding) */
    password?: string
    /** The global Wallet inventory, rather than retained V1 alone, is empty. */
    enforceNewPasswordPolicy?: boolean
  }): Promise<string> {
    if (
      (params.existingLedgerWalletId || params.existingLedgerAccountId) &&
      (params.keySource !== 'ledger' ||
        !params.existingLedgerWalletId ||
        !params.existingLedgerAccountId ||
        !params.existingLedgerWalletId.startsWith('wallet:ledger-v3:'))
    ) {
      throw new Error('Ledger Zcash projection requires an existing native Wallet and Account')
    }
    const name = params.name.trim()
    if (!name) throw new Error('Enter a wallet name')
    await rehydrateWalletStore()
    const isFirstWallet = this.store.wallets.length === 0
    const password = this.password || params.password
    if (!password) {
      throw new Error('Wallet must be unlocked to add a hardware wallet')
    }
    if (params.enforceNewPasswordPolicy ?? isFirstWallet) assertNewPassword(password)

    if (!this.isInitialized) {
      await this.initialize()
    }

    // Reuse the existing wallet when the same UFVK is already imported
    for (const existing of this.store.wallets) {
      if (!isZcashHardwareKeySource(existing.keySource)) continue
      const hw = await SecureStorage.loadHardwareWalletData(existing.id, password)
      if (!hw) {
        throw new Error(
          'An existing hardware wallet cannot be read. Remove its entry before importing again.'
        )
      }
      if (hw?.ufvk === params.ufvk) {
        if (existing.keySource !== (params.keySource ?? 'keystone')) {
          throw new Error('This Zcash account is already connected to another hardware device')
        }
        if (params.existingLedgerWalletId && existing.id !== params.existingLedgerWalletId) {
          throw new Error('This Zcash account is already added to another Ledger wallet.')
        }
        if (params.existingLedgerAccountId) {
          await this.adoptCatalogAccountPreferences(existing.id, params.existingLedgerAccountId)
        }
        await this.switchWallet(existing.id)
        return existing.id
      }
    }

    const walletId = params.existingLedgerWalletId ?? crypto.randomUUID()
    if (this.store.getWallet(walletId)) {
      throw new Error('Ledger Zcash projection conflicts with a retained Wallet')
    }
    if (params.keySource === 'ledger') {
      await SecureStorage.saveLedgerHardwareCredential(
        walletId,
        createLedgerHardwareCredential({
          ufvk: params.ufvk,
          accountHdIndex: params.accountHdIndex,
          deviceModel: params.deviceModel ?? 'unknown',
          deviceName: params.deviceName ?? 'Ledger'
        }),
        password
      )
    } else {
      await SecureStorage.saveHardwareWalletData(
        walletId,
        {
          ufvk: params.ufvk,
          seedFingerprintHex: params.seedFingerprintHex,
          accountHdIndex: params.accountHdIndex
        },
        password
      )
    }

    try {
      const core = this.getOrCreateWalletCore(walletId)
      this.currentWalletId = walletId
      await core.initialize()

      const wasmAccountId = await core.createAccountFromUfvk({
        accountName: name,
        ufvk: params.ufvk,
        seedFingerprintHex: params.seedFingerprintHex,
        accountHdIndex: params.accountHdIndex,
        keySource: params.keySource ?? 'keystone',
        birthdayHeight: params.birthdayHeight
      })

      const [addresses, actualBirthday] = await Promise.all([
        core.getUnifiedAddresses(wasmAccountId),
        core.getAccountBirthday(wasmAccountId)
      ])

      const catalogPreferences = params.existingLedgerAccountId
        ? await readImportedAccountPreferenceFlags(walletId, params.existingLedgerAccountId)
        : { isPinned: false, isHidden: false }

      const account: AccountData = {
        id: params.existingLedgerAccountId ?? crypto.randomUUID(),
        name,
        addresses,
        derivationIndex: params.accountHdIndex,
        birthdayHeight: actualBirthday ?? params.birthdayHeight ?? 0,
        isPinned: catalogPreferences.isPinned,
        isHidden: catalogPreferences.isHidden
      }

      const wallet: WalletItem = {
        id: walletId,
        name,
        seedPhraseKey: '',
        accounts: [account],
        createdAt: Date.now(),
        isPinned: false,
        keySource: params.keySource ?? 'keystone'
      }

      const startSync = params.existingLedgerWalletId === undefined
      if (params.existingLedgerWalletId) {
        // Keep the current account unchanged until Storage V2 selection runs.
        this.store.addWallet(wallet)
        await rememberSoftwareNearSelectionDecisions(wallet)
        await flushWalletStore()
      } else if (isFirstWallet) {
        await this.setPrimaryWalletState(wallet, password, startSync)
      } else {
        await this.addWalletToList(wallet)
        this.store.setCurrentAccount(walletId, account.id)
        await flushWalletStore()
        if (startSync) this.startSyncFor(walletId)
      }

      if (params.existingLedgerAccountId) {
        await clearImportedAccountPreferences(walletId, [account.id])
      }

      logger.log('Hardware wallet created', walletId)
      return walletId
    } catch (e) {
      let persisted = true
      try {
        persisted = Boolean(
          (await readWalletMetadata())?.state.wallets.some(item => item.id === walletId)
        )
      } catch {
        // Unknown commit state must retain the credential for a later recovery attempt.
      }
      if (!persisted) {
        await commitWalletMetadataDeletion(walletId)
        await SecureStorage.removeHardwareWalletData(walletId)
        this.walletCores.delete(walletId)
        this.walletCoreLastUsed.delete(walletId)
      }
      throw e
    }
  }

  private async adoptCatalogAccountPreferences(walletId: string, accountId: string): Promise<void> {
    const flags = await readImportedAccountPreferenceFlags(walletId, accountId)
    const account = this.store.getWallet(walletId)?.accounts.find(item => item.id === accountId)
    if (
      account &&
      ((flags.isPinned && !account.isPinned) || (flags.isHidden && !account.isHidden))
    ) {
      useWalletStore.getState().updateAccountInWallets(walletId, accountId, {
        isPinned: account.isPinned || flags.isPinned,
        isHidden: account.isHidden || flags.isHidden
      })
      await flushWalletStore()
    }
    await clearImportedAccountPreferences(walletId, [accountId])
  }

  getAllWallets(): WalletItem[] {
    return this.store.wallets
  }

  async removeAccountAuthoritatively(
    walletId: string,
    accountId: string
  ): Promise<'account' | 'wallet' | 'missing'> {
    const wallet = this.store.getWallet(walletId)
    if (!wallet) return 'missing'

    const accountIndex = wallet.accounts.findIndex(a => a.id === accountId)
    if (accountIndex === -1) return 'missing'

    const totalAccounts = this.store.wallets.reduce((sum, w) => sum + w.accounts.length, 0)
    if (totalAccounts <= 1) {
      throw new Error('Cannot remove the last account')
    }

    const remainingAccounts = wallet.accounts.filter(a => a.id !== accountId)

    if (remainingAccounts.length === 0) {
      await this.removeWalletAuthoritatively(walletId)
      return 'wallet'
    } else {
      const derivationIndex = wallet.accounts[accountIndex].derivationIndex
      const core = this.walletCores.get(walletId)
      const wasmAccountId = await resolveAccountIdForRemoval(
        this.getAccountMapping(walletId, accountId),
        derivationIndex,
        core?.hasWasmInitialized()
          ? () => this.resolveWasmAccountId(walletId, accountId, core)
          : undefined
      )
      await this.finishAccountRemovalCleanup(walletId, accountId, derivationIndex, wasmAccountId)
      this.store.removeAccount(walletId, accountId)
      this.currentWalletId = this.store.currentWalletId
      await flushWalletStore()
      return 'account'
    }
  }

  private async discardWalletSnapshotsForAccountRemoval(walletId: string): Promise<void> {
    this.purgingWalletIds.add(walletId)
    try {
      this.onSyncAbortRequested?.(walletId)
      await signalSyncAbort(walletId)
      await this.waitForSyncIdle(walletId, 30_000)
      if (this.isWalletActivelySyncing(walletId)) {
        throw new Error('Wallet sync is still running. Please try again.')
      }
      await this.resetWalletCoreSafely(walletId, { discard: true })
      this.clearRuntimeCaches(walletId)
      for (const network of ['mainnet', 'testnet'] as const) {
        this.clearPersistedScanHeight(walletId, network)
        await deleteWalletPersistenceAndQuarantine(`${network}_${walletId}`, network, walletId)
        await syncJobStore.remove(walletId, network)
      }
    } finally {
      this.purgingWalletIds.delete(walletId)
    }
  }

  async finishAccountRemovalCleanup(
    walletId: string,
    accountId: string,
    derivationIndex?: number,
    wasmAccountId?: number | null
  ): Promise<void> {
    this.recipientRecovery.cancel(walletId, accountId)
    await Promise.all([
      blockAccountRecords('mainnet', walletId, accountId),
      blockAccountRecords('testnet', walletId, accountId)
    ])
    if (wasmAccountId === undefined && derivationIndex !== undefined) {
      const core = this.walletCores.get(walletId)
      wasmAccountId = await resolveAccountIdForRemoval(
        this.getAccountMapping(walletId, accountId),
        derivationIndex,
        core?.hasWasmInitialized()
          ? async () => {
              const ids = await core.getAllAccountIds()
              for (const id of ids) {
                if ((await core.getAccountHdIndex(id)) === derivationIndex) return id
              }
              return null
            }
          : undefined
      )
    }
    if (wasmAccountId !== null && wasmAccountId !== undefined) {
      await blockVotingState(this.network, walletId, wasmAccountId)
      await deleteVotingState(`${this.network}_${walletId}_${wasmAccountId}`)
    }
    await this.discardWalletSnapshotsForAccountRemoval(walletId)
    await Promise.all([
      this.accountDataStore.deleteAccountData('mainnet', walletId, accountId, derivationIndex),
      this.accountDataStore.deleteAccountData('testnet', walletId, accountId, derivationIndex)
    ])
    this.clearRuntimeCaches(walletId, accountId)
  }

  async switchWallet(walletId: string): Promise<void> {
    await this.ensureSingleWalletSyncTarget(walletId)

    const wallet = this.store.getWallet(walletId)
    if (!wallet) {
      throw new Error('Wallet not found')
    }

    if (!wallet.accounts[0] || !isAccountProjected(wallet, wallet.accounts[0])) {
      throw new Error('Connect this hardware wallet on the current network first.')
    }
    this.store.setCurrentAccount(walletId, wallet.accounts[0].id)
    this.currentWalletId = walletId

    if (this.password) {
      const credential = await this.loadWalletCredential(walletId, this.password)
      if (credential) {
        const core = this.getOrCreateWalletCore(walletId)
        const dbKey = `${this.network}_${walletId}`
        const firstAccount = wallet.accounts[0]
        const derivationIndex = firstAccount?.derivationIndex || 0

        if (!core.hasAccount()) {
          await core.ensureInitialized(dbKey)

          let restored = false
          try {
            restored = await core.restoreFromDB(derivationIndex)
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            if (isRetryableWalletRpcError(msg)) {
              logger.warn('switchWallet: deferring account restore', walletId)
              this.bindCredentialToCore(core, credential, derivationIndex)
              return
            }
            throw e
          }

          if (!restored) {
            logger.log('No accounts restored, creating new account...', walletId)
            await this.createWasmAccount(walletId, firstAccount, core, credential)
          } else {
            logger.log('Accounts restored from DB, skipping creation', walletId)
            this.bindCredentialToCore(core, credential, derivationIndex)
          }
        } else {
          if (!(await core.hasAccountForDerivation(derivationIndex))) {
            const restored = await core.restoreFromDB(derivationIndex)
            if (!restored) throw new Error('Active Zcash account could not be restored')
          }
          this.bindCredentialToCore(core, credential, derivationIndex)
        }

        const fromMnemonic = await core.getAddresses(undefined, undefined, derivationIndex)
        const addresses = mergeAccountAddresses(firstAccount.addresses, fromMnemonic)

        this.store.updateAccountInWallets(walletId, firstAccount.id, { addresses })

        chrome.runtime
          .sendMessage({
            type: 'ACCOUNT_SWITCHED',
            walletId,
            accountId: firstAccount.id
          })
          .catch(error => {
            logger.warn(
              `Failed to notify background about wallet switch: ${error instanceof Error ? error.message : String(error)}`,
              walletId,
              firstAccount.id
            )
          })
      }
    }

    logger.refreshCache(this.store.wallets)
  }

  /**
   * Reinitialize live wallet cores when their lightwalletd configuration changes.
   */
  async applyRpcEndpointChange(): Promise<void> {
    await syncActiveRpcEndpointPreferencesFromStorage()
    await this.reloadZcashRpcConnections()
  }

  async reloadZcashRpcConnections(): Promise<void> {
    const lightwalletdUrl = getNetworkConfig(this.network).rpcUrl

    // Live cores plus the current wallet: the current wallet's WebWallet may
    // still be alive in the offscreen worker even if this context (background
    // service worker) restarted and holds no core for it. Other wallets are
    // migrated lazily — the worker recreates them on next init because the
    // requested URL no longer matches its cached config.
    const walletIds = new Set<string>(this.walletCores.keys())
    if (this.currentWalletId) walletIds.add(this.currentWalletId)
    const storeCurrentWalletId = this.store.currentWalletId
    if (storeCurrentWalletId) walletIds.add(storeCurrentWalletId)
    walletIds.delete('__init__')

    const logPrefix = 'RPC SWITCH'
    logger.log(`[${logPrefix}] applying endpoint to ${walletIds.size} wallet(s)`)

    const failed: string[] = []
    for (const walletId of walletIds) {
      const dbKey = `${this.network}_${walletId}`
      try {
        await this.reloadWalletRuntime(walletId, { mode: 'rpc_switch', dbKey, lightwalletdUrl })
        await this.ensureWalletCoreAccount(walletId)
      } catch {
        logger.error(`[${logPrefix}] reload failed`, walletId)
        failed.push(walletId)
      }
    }

    if (failed.length > 0) {
      throw new Error(`RPC endpoint reload failed for: ${failed.join(', ')}`)
    }
    logger.log(`[${logPrefix}] completed`)
  }

  async removeWalletAuthoritatively(
    walletId: string,
    removedAccountIds?: readonly string[]
  ): Promise<void> {
    const wallet = this.store.getWallet(walletId)
    const accountIds = removedAccountIds ?? wallet?.accounts.map(account => account.id) ?? []
    await commitWalletMetadataDeletion(walletId, accountIds)
    await this.purgeWalletData(walletId)
    if (accountIds.length > 0) {
      await this.accountDataStore.deleteWalletData('mainnet', walletId, [...accountIds])
      await this.accountDataStore.deleteWalletData('testnet', walletId, [...accountIds])
    }

    await SecureStorage.removeWalletSeedPhrase(walletId)
    await SecureStorage.removeHardwareWalletData(walletId)
    this.store.removeWallet(walletId)
    this.currentWalletId = this.store.currentWalletId
    await flushWalletStore()
  }

  async changePasswordAuthoritatively(currentPassword: string, newPassword: string): Promise<void> {
    assertNewPassword(newPassword)
    if (!this.store.wallets.length) {
      throw new Error('No wallet data found')
    }

    const credentials: V1PlaintextCredential[] = []
    for (const wallet of this.store.wallets) {
      if (isZcashHardwareKeySource(wallet.keySource)) {
        const hw = await SecureStorage.loadStoredHardwareCredential(wallet.id, currentPassword)
        if (!hw || hw.vendor !== wallet.keySource) {
          throw new Error('Current password is incorrect')
        }
        credentials.push({ storageKey: `hw_${wallet.id}`, plaintext: JSON.stringify(hw) })
      } else {
        const seedPhrase = await SecureStorage.loadWalletSeedPhrase(wallet.id, currentPassword)
        if (!seedPhrase) {
          throw new Error('Current password is incorrect')
        }
        credentials.push({
          storageKey: `seed_${wallet.id}`,
          plaintext: JSON.stringify({ seedPhrase })
        })
      }
    }

    await replaceV1CredentialPassword(credentials, currentPassword, newPassword)

    this.setSessionPassword(newPassword)
    this.sessionCredentialWalletId = null
    await SecureStorage.resetLoginAttempts()
  }

  requestSync(): void {
    this.onSyncRequested?.()
  }

  canRecoverSyncJournal(record: WalletPersistenceQuarantineRecord | null): boolean {
    if (!isRecoverableSyncJournal(record)) return false
    const core = this.walletCores.get(record.walletId)
    return !core || this.failedJournalRecoveries.get(core) !== record.detectedAt
  }

  private async recoverSyncJournal(
    record: WalletPersistenceQuarantineRecord,
    syncWalletId: string,
    core: ZcashWalletCore,
    account: AccountData,
    isCancelled: () => boolean,
    signal?: AbortSignal
  ): Promise<number> {
    const { walletId, key } = record
    const network = this.network
    if (
      record.network !== network ||
      walletId !== syncWalletId ||
      key !== `${network}_${walletId}`
    ) {
      throw new Error('Invalid wallet journal recovery scope')
    }
    const generation = this.walletRuntimeGeneration.get(walletId)
    const passwordGeneration = this.passwordGeneration
    const assertActive = () => {
      if (
        isCancelled() ||
        this.network !== network ||
        this.passwordGeneration !== passwordGeneration ||
        this.walletRuntimeGeneration.get(walletId) !== generation ||
        !this.store.getAccount(walletId, account.id)
      ) {
        throw new Error('Wallet journal recovery was interrupted')
      }
    }
    const restoreCheckpoint = async () => {
      assertActive()
      await this.withWalletCoreLock(walletId, async () => {
        assertActive()
        await core.reloadRuntime(key, undefined, undefined, undefined, undefined, true)
        assertActive()
        for (const existing of this.store.getWallet(walletId)?.accounts ?? []) {
          if (
            isAccountNetworkEnabled(existing, network, 'zcash') &&
            existing.derivationIndex !== account.derivationIndex &&
            !(await core.restoreFromDB(existing.derivationIndex))
          ) {
            throw new Error('Saved Zcash checkpoint does not contain every enabled account')
          }
        }
        if (!(await core.restoreFromDB(account.derivationIndex))) {
          throw new Error('Saved Zcash checkpoint does not contain the sync account')
        }
        assertActive()
        if (!this.isLocked()) {
          await this.restoreSessionToCore(walletId, core, account.derivationIndex)
        }
      })
      assertActive()
      this.clearWalletSummaryCache(walletId)
      const summary = await core.getWalletSummary({ allowDuringSync: true })
      assertActive()
      const height = summary?.fully_scanned_height ?? 0
      if (!Number.isSafeInteger(height) || height <= 0) {
        throw new Error('Saved Zcash checkpoint has no verified scan height')
      }
      await clearSyncAbort(walletId)
      assertActive()
      return height
    }

    const manifest = await getJournalManifest(network, walletId, true)
    if (!manifest || manifest.nextSeq <= manifest.baseSnapshotSeq) {
      throw new Error('Quarantined sync journal has no pending entries')
    }
    const checkpointHeight = await restoreCheckpoint()
    let height = checkpointHeight
    let mode: 'replayed' | 'rescan' = 'replayed'
    try {
      if (!(await core.replayJournalEntries(network, walletId))) {
        throw new Error('No entries were replayed from the quarantined sync journal')
      }
    } catch (error) {
      assertActive()
      const message = error instanceof Error ? error.message : String(error)
      if (
        isRetryableWalletRpcError(message) ||
        isRpcEndpointError(error) ||
        /abort|timed?\s*out|closed|disconnected|crash|panicked/i.test(message) ||
        (await hasPendingZcashTxForWallet(walletId, { requireReadable: true }))
      ) {
        throw error
      }
      height = await restoreCheckpoint()
      mode = 'rescan'
    }
    if (mode === 'replayed') {
      const summary = await core.getWalletSummary({ allowDuringSync: true })
      const replayedHeight = summary?.fully_scanned_height ?? checkpointHeight
      if (!Number.isSafeInteger(replayedHeight) || replayedHeight < checkpointHeight) {
        throw new Error('Zcash journal replay returned an invalid scan height')
      }
      height = replayedHeight
    }
    assertActive()
    await finishSyncJournalRecovery(record, manifest, mode, signal)
    logger.info(
      mode === 'rescan'
        ? 'Resuming Zcash sync from a saved checkpoint'
        : 'Retried Zcash sync journal successfully',
      walletId,
      account.id
    )
    return height
  }

  /**
   * Synchronize blockchain data by downloading and processing new blocks.
   * Broadcasts progress via chrome.runtime.sendMessage so popup can update UI.
   * Should only be called from background service worker context.
   */
  async syncBlocks(
    syncWalletId: string,
    syncAccountId: string,
    options: SyncBlocksOptions
  ): Promise<SyncOutcome> {
    const { signal, yieldSignal } = options
    const isCancelled = () => signal.aborted
    const now = Date.now()
    const invocationStartedAt = performance.now()
    const debugRequestId = __DEBUG_LOGS__ ? createDebugRequestId('zcash-sync') : undefined
    const trace = <T>(stage: string, operation: () => Promise<T>) =>
      traceDebugStage(debugRequestId, stage, operation)
    const delaySignal = yieldSignal ? AbortSignal.any([signal, yieldSignal]) : signal
    const shouldYield = (checkBudget = true) =>
      yieldSignal?.aborted ||
      (checkBudget &&
        options.maxDurationMs !== undefined &&
        performance.now() - invocationStartedAt >= options.maxDurationMs)

    const syncNetwork = this.network
    if (!syncWalletId || !syncAccountId) return { status: 'skipped' }

    const syncAccount = this.store.getAccount(syncWalletId, syncAccountId)
    if (!syncAccount || !isAccountNetworkEnabled(syncAccount, syncNetwork, 'zcash')) {
      return { status: 'skipped' }
    }

    const core = this.walletCores.get(syncWalletId)
    if (!core) {
      logger.log('WalletCore not found, skipping', syncWalletId)
      return { status: 'skipped' }
    }

    const persistenceKey = `${syncNetwork}_${syncWalletId}`
    const persistenceQuarantine = await getWalletPersistenceQuarantine(persistenceKey).catch(
      () => null
    )
    if (persistenceQuarantine && !this.canRecoverSyncJournal(persistenceQuarantine)) {
      logger.warn(
        'Wallet recovery data is quarantined; explicit resync is required',
        syncWalletId,
        syncAccountId
      )
      this.clearPersistedScanHeight(syncWalletId, syncNetwork)
      this.accountDataStore.setWalletSyncStateFor(syncNetwork, syncWalletId, {
        isSyncing: false,
        syncProgress: 0,
        etaMs: null,
        syncReason: 'wallet_state_error'
      })
      await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
      return {
        status: 'failed',
        error: 'Wallet recovery data is quarantined; explicit resync is required',
        reason: 'wallet_state_error'
      }
    }

    if (!persistenceQuarantine && !core.hasAccount()) {
      logger.log('No account in walletCore, skipping', syncWalletId)
      return { status: 'skipped' }
    }

    const reinitializeSyncCore = async () => {
      this.clearAccountMappingCache(syncWalletId)
      await core.reinitialize(persistenceKey)
      if (!this.password) return
      const seedPhrase = await SecureStorage.loadWalletSeedPhrase(syncWalletId, this.password)
      if (!seedPhrase) return
      const selectedId =
        this.store.currentWalletId === syncWalletId ? this.store.currentAccountId : null
      const account = this.store.getAccount(syncWalletId, selectedId ?? syncAccountId)
      if (account && isAccountNetworkEnabled(account, syncNetwork, 'zcash')) {
        await core.restoreFromDB(account.derivationIndex)
      }
    }

    const currentSyncState = this.accountDataStore.getWalletSyncState(syncNetwork, syncWalletId)
    const publishSyncFailure = (reason: SyncReason) => {
      const { syncProgress } = this.accountDataStore.getWalletSyncState(syncNetwork, syncWalletId)
      this.updateSyncProgressForWallet(syncWalletId, {
        isSyncing: false,
        syncProgress,
        etaMs: null,
        syncReason: reason
      })
    }
    const startedWithSyncedBalance =
      currentSyncState.latestHeight > 0 &&
      currentSyncState.currentHeight >= currentSyncState.latestHeight

    const setSyncState = (partial: Partial<import('@/store/account-data-store').SyncState>) => {
      this.accountDataStore.setWalletSyncStateFor(syncNetwork, syncWalletId, partial)
    }
    let lastPersistedHeight = currentSyncState.lastPersistedHeight
    const setLastPersistedHeight = (height?: number) => {
      const confirmed =
        height !== undefined && Number.isSafeInteger(height) && height > 0 ? height : undefined
      if (
        confirmed === lastPersistedHeight ||
        this.network !== syncNetwork ||
        this.purgingWalletIds.has(syncWalletId)
      )
        return
      lastPersistedHeight = confirmed
      setSyncState({ lastPersistedHeight })
    }

    if (this.isWalletSyncOperationActive(syncWalletId)) {
      logger.log('Already in progress, skipping', syncWalletId, syncAccountId)
      return { status: 'skipped' }
    }

    logger.log('Starting sync...', syncWalletId, syncAccountId)

    let snapshotFailed = false
    let syncSessionActive = false
    let partialReason: SyncReason | undefined
    let automaticResync: { birthdayHeight: number } | null = null
    this.advanceWalletRuntimeGeneration(syncWalletId)
    this.activeSyncWalletIds.add(syncWalletId)
    try {
      let latestHeight = 0
      let birthdayHeight = 0
      let fullyScannedHeight = 0
      let hasCleanScanSummary = false
      let recoveredJournal = false
      const tryJournalRecovery = async (record: WalletPersistenceQuarantineRecord) => {
        partialReason = 'wallet_state_error'
        snapshotFailed = true
        setLastPersistedHeight()
        if (isCancelled()) return false
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: true,
          syncProgress: currentSyncState.syncProgress,
          syncReason: null
        })
        try {
          fullyScannedHeight = await this.recoverSyncJournal(
            record,
            syncWalletId,
            core,
            syncAccount,
            isCancelled,
            signal
          )
        } catch (error) {
          if (isCancelled()) return false
          this.failedJournalRecoveries.set(core, record.detectedAt)
          throw error
        }
        snapshotFailed = false
        partialReason = undefined
        recoveredJournal = true
        setLastPersistedHeight(fullyScannedHeight)
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: true,
          syncProgress: currentSyncState.syncProgress,
          currentHeight: fullyScannedHeight,
          syncReason: null
        })
        return true
      }
      const hasPersistedSnapshot = await hasWalletDb(`${syncNetwork}_${syncWalletId}`)
      if (!hasPersistedSnapshot || persistenceQuarantine) setLastPersistedHeight()

      const abortBeforeScan = (): SyncOutcome => {
        setSyncState({ isSyncing: false, etaMs: null })
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress: currentSyncState.syncProgress,
          etaMs: null
        })
        return { status: 'aborted' }
      }
      if (isCancelled()) return abortBeforeScan()
      if (persistenceQuarantine && !(await tryJournalRecovery(persistenceQuarantine))) {
        return abortBeforeScan()
      }

      try {
        const wasmProgress = await this.readSyncProgressFromWasm(syncWalletId, core, {
          forSyncDecision: true,
          tipMaxAgeMs: options.routine ? WALLET_CONFIG.SYNC.TARGET_BLOCK_INTERVAL_MS : 0,
          signal
        })
        if (isCancelled()) return abortBeforeScan()
        if (wasmProgress.networkTipError) throw wasmProgress.networkTipError
        if (
          !recoveredJournal &&
          !wasmProgress.summary &&
          !wasmProgress.dirty &&
          currentSyncState.currentHeight > 0 &&
          currentSyncState.syncProgress > 0
        ) {
          publishSyncFailure('sync_stall')
          return { status: 'partial', reason: 'sync_stall' }
        }
        latestHeight = wasmProgress.chainTip
        hasCleanScanSummary = !!wasmProgress.summary && !wasmProgress.dirty
        if (!recoveredJournal) fullyScannedHeight = wasmProgress.fullyScanned

        const wallet = this.store.getWallet(syncWalletId)
        const account = wallet?.accounts.find(a => a.id === syncAccountId)
        birthdayHeight = account?.birthdayHeight || 0

        if (!Number.isSafeInteger(latestHeight) || latestHeight <= 0) {
          throw new Error('Failed to resolve chain height from network and wallet summary')
        }
      } catch (e) {
        if (isCancelled()) return abortBeforeScan()
        logger.warn('Failed to fetch latest height', syncWalletId, syncAccountId, e)
        await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
        publishSyncFailure('network_error')
        return {
          status: 'failed',
          error: String(e),
          reason: 'network_error'
        }
      }

      const syncThreshold = WALLET_CONFIG.SYNC.SILENT_SYNC_THRESHOLD_BLOCKS
      const birthdayBase = Math.max(0, birthdayHeight - 1)
      const hasPreviousProgress =
        currentSyncState.currentHeight > 0 && currentSyncState.syncProgress < 100
      const resolveProgressBase = (scanBase: number) => {
        const previousBase = currentSyncState.progressBaseHeight
        return hasPreviousProgress &&
          previousBase !== undefined &&
          previousBase >= birthdayBase &&
          previousBase <= scanBase
          ? previousBase
          : scanBase
      }
      let replayProgressBase: number | undefined
      const journaledScanRanges: Array<{ start: number; end: number }> = []
      const scannedBeyondHeight = (height: number, tip = latestHeight) =>
        journaledScanRanges.reduce(
          (count, range) =>
            count + Math.max(0, Math.min(range.end, tip + 1) - Math.max(range.start, height + 1)),
          0
        )
      const finishAborted = async (preserveCheckpoint = false): Promise<SyncOutcome> => {
        setSyncState({ isSyncing: false, etaMs: null })
        const { syncProgress } = this.accountDataStore.getWalletSyncState(syncNetwork, syncWalletId)
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress,
          etaMs: null
        })
        if (preserveCheckpoint) {
          await syncJobStore.upsert(syncWalletId, syncNetwork, { status: 'paused' }).catch(() => {})
        } else {
          await syncJobStore
            .markInterrupted(syncWalletId, syncNetwork, lastPersistedHeight)
            .catch(() => {})
        }
        return { status: 'aborted' }
      }

      const quarantineJournalAndFail = async (
        reason: 'journal-without-snapshot' | 'journal-replay-aborted' | 'reorg-rewind-failed'
      ): Promise<SyncOutcome> => {
        snapshotFailed = true
        setLastPersistedHeight()
        partialReason = 'wallet_state_error'
        await quarantineWalletPersistence({
          key: persistenceKey,
          network: syncNetwork,
          walletId: syncWalletId,
          reason,
          snapshot: false,
          journal: true
        })
        setSyncState({ isSyncing: false, syncProgress: 0, etaMs: null })
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress: 0,
          etaMs: null,
          syncReason: 'wallet_state_error'
        })
        await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
        return {
          status: 'failed',
          error: 'Wallet recovery journal was quarantined; explicit resync is required',
          reason: 'wallet_state_error'
        }
      }

      const staleCompletedJob = await syncJobStore.get(syncWalletId, syncNetwork)
      const journalManifestEarly = await getJournalManifest(syncNetwork, syncWalletId)
      const hasPendingJournal =
        !!journalManifestEarly &&
        journalManifestEarly.nextSeq > (journalManifestEarly.baseSnapshotSeq ?? 0)
      if (!recoveredJournal) {
        const savedHeight =
          lastPersistedHeight ??
          (!hasPendingJournal &&
          (staleCompletedJob?.status === 'completed' || staleCompletedJob?.status === 'paused') &&
          staleCompletedJob.lastPersistedHeight === fullyScannedHeight
            ? staleCompletedJob.lastPersistedHeight
            : undefined)
        setLastPersistedHeight(
          hasPersistedSnapshot &&
            hasCleanScanSummary &&
            savedHeight !== undefined &&
            savedHeight <= fullyScannedHeight
            ? savedHeight
            : undefined
        )
      }
      const canPauseBeforeScan =
        hasPersistedSnapshot &&
        !hasPendingJournal &&
        staleCompletedJob?.status === 'completed' &&
        staleCompletedJob.lastPersistedHeight === fullyScannedHeight &&
        fullyScannedHeight >= latestHeight - syncThreshold
      if (staleCompletedJob?.status === 'completed' && hasPendingJournal) {
        logger.warn(
          'Sync job marked completed but journal has uncommitted entries; replay required',
          syncWalletId,
          syncAccountId
        )
        await syncJobStore
          .markInterrupted(syncWalletId, syncNetwork, lastPersistedHeight)
          .catch(() => {})
      } else if (
        staleCompletedJob?.status === 'completed' &&
        fullyScannedHeight < latestHeight - syncThreshold
      ) {
        logger.warn(
          `Sync job marked completed but wallet is behind (scanned=${fullyScannedHeight}, tip=${latestHeight}), resuming`,
          syncWalletId,
          syncAccountId
        )
        await syncJobStore
          .markInterrupted(syncWalletId, syncNetwork, lastPersistedHeight)
          .catch(() => {})
      }

      // Journal replay: check if there are uncommitted journal entries to replay
      if (!recoveredJournal) {
        const journalManifest = await getJournalManifest(syncNetwork, syncWalletId, true).catch(
          error => {
            snapshotFailed = true
            throw error
          }
        )
        if (journalManifest && journalManifest.nextSeq > (journalManifest.baseSnapshotSeq ?? 0)) {
          if (!hasPersistedSnapshot) {
            logger.warn(
              'Journal exists without persisted DB snapshot; quarantining recovery data',
              syncWalletId,
              syncAccountId
            )
            return quarantineJournalAndFail('journal-without-snapshot')
          } else {
            logger.log('Sync recovery: replaying journal entries...', syncWalletId, syncAccountId)
            try {
              if (isCancelled()) {
                return finishAborted()
              }
              if (!isNearChainTip(fullyScannedHeight, latestHeight)) {
                const scanBase = Math.max(fullyScannedHeight, birthdayBase)
                const progressBase = resolveProgressBase(scanBase)
                const ranges = await loadJournalScanRanges(
                  syncNetwork,
                  syncWalletId,
                  journalManifest.baseSnapshotSeq ?? 0,
                  journalManifest.nextSeq
                ).catch(() => [])
                if (isCancelled()) return finishAborted()
                for (const { start, end } of ranges)
                  recordScannedRange(journaledScanRanges, start, end)
                const syncProgress = Math.min(
                  98,
                  Math.max(
                    hasPreviousProgress ? currentSyncState.syncProgress : 0,
                    getPartialSyncProgress(
                      scanBase,
                      progressBase,
                      latestHeight,
                      scannedBeyondHeight(scanBase, latestHeight)
                    )
                  )
                )
                replayProgressBase = progressBase
                setSyncState({ progressBaseHeight: progressBase })
                this.updateSyncProgressForWallet(syncWalletId, {
                  isSyncing: true,
                  syncProgress,
                  currentHeight: fullyScannedHeight,
                  latestHeight,
                  etaMs: null
                })
              }
              await clearSyncAbort(syncWalletId).catch(() => {})
              const replayedCount = await core.replayJournalEntries(syncNetwork, syncWalletId)
              if (isCancelled()) {
                logger.log('Aborted after journal replay', syncWalletId, syncAccountId)
                return finishAborted()
              }
              if (replayedCount > 0) {
                logger.log(
                  `Sync recovery: replayed ${replayedCount} journal entries`,
                  syncWalletId,
                  syncAccountId
                )
                fullyScannedHeight = await this.safePostReplaySummary(
                  syncWalletId,
                  syncAccountId,
                  core,
                  fullyScannedHeight
                )
              }
            } catch (replayErr) {
              if (isCancelled()) {
                return finishAborted()
              }
              journaledScanRanges.length = 0
              replayProgressBase = undefined
              const replayMessage =
                replayErr instanceof Error ? replayErr.message : String(replayErr)
              if (replayMessage.includes('Sync aborted')) {
                logger.warn(
                  'Journal replay hit stale abort after reload; quarantining recovery data',
                  syncWalletId,
                  syncAccountId
                )
                await clearSyncAbort(syncWalletId).catch(() => {})
                return quarantineJournalAndFail('journal-replay-aborted')
              } else {
                logger.warn('Journal replay failed; attempting automatic recovery', syncWalletId)
                snapshotFailed = true
                partialReason = 'wallet_state_error'
                const record = await quarantineWalletPersistence({
                  key: persistenceKey,
                  network: syncNetwork,
                  walletId: syncWalletId,
                  reason: 'journal-replay-failed',
                  snapshot: false,
                  journal: true
                })
                if (!this.canRecoverSyncJournal(record)) {
                  throw new Error('Wallet journal is not eligible for automatic recovery')
                }
                if (!(await tryJournalRecovery(record))) return finishAborted()
              }
            }
          }
        }
      }

      if (!Number.isSafeInteger(latestHeight) || latestHeight <= 0) {
        await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
        publishSyncFailure('network_error')
        return { status: 'failed', error: 'invalid chain height', reason: 'network_error' }
      }

      // Every journal needs a persisted account/chain-state anchor, even when
      // the first scan is interrupted before its first periodic checkpoint.
      if (!hasPersistedSnapshot) {
        try {
          await this.persistWalletDbDuringSync(syncWalletId)
          setLastPersistedHeight(hasCleanScanSummary ? fullyScannedHeight : undefined)
          logger.log('Initial sync snapshot saved', syncWalletId, syncAccountId)
        } catch (error) {
          snapshotFailed = true
          partialReason = 'wallet_state_error'
          logger.warn(
            `Initial sync snapshot failed: ${error instanceof Error ? error.message : String(error)}`,
            syncWalletId,
            syncAccountId,
            error
          )
          throw error
        }
      }

      if (!hasPendingJournal) {
        try {
          await this.initializeBonsaiAddresses(syncWalletId, syncAccountId, isCancelled)
        } catch {
          logger.warn('Bonsai address initialization deferred', syncWalletId)
        }
        if (isCancelled()) return finishAborted(canPauseBeforeScan)
      }

      const pendingZcashTxPre = !options.routine && (await hasPendingZcashTxForWallet(syncWalletId))
      const syncNeedsSettlement =
        !!options.waitForTipAdvance ||
        options.settlementHeight !== undefined ||
        pendingZcashTxPre ||
        (await this.hasPendingJournal(syncWalletId))

      if (fullyScannedHeight >= latestHeight) {
        const shouldCatchUp =
          options.settlementHeight === undefined && (options.waitForTipAdvance || pendingZcashTxPre)

        if (shouldCatchUp) {
          const baselineTip = latestHeight
          for (let attempt = 0; attempt < 2 && fullyScannedHeight >= latestHeight; attempt++) {
            if (isCancelled() || shouldYield()) break
            await waitForDelayOrAbort(WALLET_CONFIG.SYNC.TARGET_BLOCK_INTERVAL_MS, delaySignal)
            if (isCancelled() || shouldYield()) break
            try {
              latestHeight = await lightwalletd(getNetworkConfig(syncNetwork), {
                signal
              }).getLatestBlockHeight()
              if (latestHeight > baselineTip) break
            } catch {
              /* retry on next attempt */
            }
          }

          if (isCancelled()) return finishAborted(canPauseBeforeScan)

          if (fullyScannedHeight >= latestHeight) {
            try {
              const summary = await core.getWalletSummary()
              if (summary) {
                fullyScannedHeight = summary.fully_scanned_height || fullyScannedHeight
                latestHeight = Math.max(latestHeight, summary.chain_tip_height || 0)
              }
            } catch {
              /* continue with current heights */
            }
          }
        }

        if (shouldYield()) {
          return { status: 'partial' }
        }

        if (fullyScannedHeight >= latestHeight && !syncNeedsSettlement) {
          logger.log(
            `Already synced to latest height (${fullyScannedHeight}/${latestHeight}), skipping`,
            syncWalletId,
            syncAccountId
          )
          if (lastPersistedHeight === undefined) {
            await syncJobStore.upsert(syncWalletId, syncNetwork, {
              status: 'completed',
              targetHeight: latestHeight,
              lastPersistedHeight: 0
            })
          } else {
            await syncJobStore.markCompleted(
              syncWalletId,
              syncNetwork,
              lastPersistedHeight,
              latestHeight
            )
          }
          await trace('background-final-balance-refresh', async () =>
            options.refreshBalancesBeforeCompletion?.()
          )
          setSyncState({ lastSyncTime: now })
          this.updateSyncProgressForWallet(syncWalletId, {
            isSyncing: false,
            syncProgress: 100,
            currentHeight: fullyScannedHeight,
            latestHeight,
            etaMs: null,
            syncReason: null
          })
          this.automaticResyncAttemptedWalletIds.delete(syncWalletId)
          return { status: 'completed' }
        }

        if (fullyScannedHeight >= latestHeight && syncNeedsSettlement) {
          logger.log(
            `At chain tip with pending settlement; continuing sync (${fullyScannedHeight}/${latestHeight})`,
            syncWalletId,
            syncAccountId
          )
        }
      }

      const isSilentSync =
        !this.accountDataStore.getWalletSyncState(syncNetwork, syncWalletId).isSyncing &&
        (isNearChainTip(fullyScannedHeight, latestHeight) ||
          (options.priority === 'background' &&
            fullyScannedHeight > 0 &&
            latestHeight - fullyScannedHeight <=
              WALLET_CONFIG.SYNC.BACKGROUND_SILENT_SYNC_MAX_BLOCKS))
      const syncTargetHeight = latestHeight
      const syncBase = Math.max(fullyScannedHeight, birthdayBase)
      const totalRange = Math.max(0, latestHeight - syncBase)
      const scanBatchLimit = getScanBatchLimit(totalRange)
      const isSmallRoutineSync =
        options.routine === true && totalRange <= WALLET_CONFIG.SYNC.SCAN_BATCH_MIN_BLOCKS
      const progressBase = replayProgressBase ?? resolveProgressBase(syncBase)
      const progressAt = (height: number, tip = latestHeight, includeJournaled = true) =>
        getPartialSyncProgress(
          height,
          progressBase,
          tip,
          includeJournaled ? scannedBeyondHeight(Math.max(height, progressBase), tip) : 0
        )
      const initialProgress = progressAt(syncBase)
      const silentSyncProgress =
        hasPreviousProgress && currentSyncState.syncProgress > 0
          ? currentSyncState.syncProgress
          : 100
      if (!isSilentSync) {
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: true,
          syncProgress: initialProgress,
          currentHeight: syncBase,
          latestHeight,
          etaMs: null
        })
      }

      if (isCancelled()) return finishAborted(canPauseBeforeScan)
      await core.beginSyncSession()
      syncSessionActive = true

      let sessionSetupDone = false
      let batchesSinceRefresh = 0
      const REFRESH_EVERY_N = WALLET_CONFIG.SYNC.SESSION_SETUP_REFRESH_EVERY_N_BATCHES

      const showSyncUi = !isSilentSync

      if (isSilentSync) {
        logger.log(
          `Silent sync (${latestHeight - fullyScannedHeight} blocks from tip)`,
          syncWalletId,
          syncAccountId
        )
        setSyncState({ isSyncing: false, lastSyncTime: Date.now(), etaMs: null })
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress: silentSyncProgress,
          currentHeight: fullyScannedHeight,
          latestHeight,
          etaMs: null,
          syncReason: currentSyncState.syncReason ?? null
        })
      } else if (showSyncUi) {
        setSyncState({ isSyncing: true, lastSyncTime: Date.now(), etaMs: null })
      }

      setSyncState({
        currentHeight: syncBase,
        latestHeight,
        progressBaseHeight: progressBase,
        syncProgress: showSyncUi ? initialProgress : silentSyncProgress,
        etaMs: null
      })
      if (showSyncUi) {
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: true,
          syncProgress: initialProgress,
          currentHeight: syncBase,
          latestHeight,
          etaMs: null
        })
      }

      logger.refreshCache(this.store.wallets)
      const syncLogPrefix = logger.getSyncPrefix(syncWalletId, syncAccountId)

      const isCurrentWallet = syncWalletId === this.currentWalletId
      await syncJobStore.markRunning(
        syncWalletId,
        syncAccountId,
        syncNetwork,
        latestHeight,
        lastPersistedHeight ?? 0,
        options.maxDurationMs === undefined
      )

      logger.log(
        `Serial sync: base=${syncBase} latest=${latestHeight} range=${totalRange} batchLimit=${scanBatchLimit}${isCurrentWallet ? ' (current)' : ''}`,
        syncWalletId,
        syncAccountId
      )

      let hasMore = true
      let batchCount = 0
      let lastSnapshotHeight = fullyScannedHeight
      let lastSummaryHeight = syncBase
      let lastJournalRangeEnd = syncBase
      let aborted = false
      let interruptedBeforeCommit = false
      let hasScannedBatch = false
      const startTime = performance.now()
      let batchAttempt = 0
      let budgetExhausted = false
      let lastPersistBatch = 0
      let consecutiveErrors = 0
      let consecutiveRewinds = 0
      const MAX_CONSECUTIVE_ERRORS = 3
      const CHECKPOINT_EVERY_N_BATCHES = WALLET_CONFIG.SYNC.SUMMARY_REFRESH_EVERY_N_BATCHES
      const CHECKPOINT_FALLBACK_MS = 90 * 1000
      let journalAccumulatedBytes = 0
      const MIN_BATCH_MS_FOR_ETA = 5000
      let historicElapsedMs = 0
      let historicDisplayScanned = 0
      let lastPersistTime = 0
      let lastDisplayHeight = syncBase
      const publishScanProgress = (etaMs?: number | null, progressTargetHeight = latestHeight) => {
        if (!showSyncUi) return
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: true,
          syncProgress: progressAt(lastDisplayHeight, progressTargetHeight),
          currentHeight: lastDisplayHeight,
          latestHeight,
          etaMs
        })
      }
      const observeScanProgress = (progress: {
        fullyScanned: number
        chainTip: number
        dirty: boolean
      }) => {
        latestHeight = Math.max(latestHeight, progress.chainTip)
        if (progress.dirty || progress.fullyScanned <= 0) return
        lastSummaryHeight = Math.max(lastSummaryHeight, progress.fullyScanned)
        lastDisplayHeight = Math.max(lastDisplayHeight, progress.fullyScanned)
      }
      let lastStallKey = ''
      let stallCount = 0
      const REORG_STALL_MAX = WALLET_CONFIG.SYNC.REORG_STALL_MAX_ATTEMPTS
      // Refresh when queued ranges end before this session's captured target.
      let forceRefreshNext = false
      let lastPrepareWasRefresh = false
      let routineBatchDispatched = false

      while (hasMore) {
        if (isCancelled()) {
          logger.log('Sync aborted during batch', syncWalletId, syncAccountId)
          aborted = true
          break
        }
        if (routineBatchDispatched || shouldYield(options.routine || hasScannedBatch)) {
          budgetExhausted = true
          if (!routineBatchDispatched) {
            logger.info('Background sync budget reached; saving partial progress', syncWalletId)
          }
          break
        }

        const tipEntry = this.walletSummaryCache.get(syncWalletId)
        if (tipEntry) {
          const tipSummary = tipEntry.summary
          latestHeight = Math.max(
            latestHeight,
            tipEntry.latestHeight,
            tipSummary?.chain_tip_height || 0
          )
          if (tipSummary?.fully_scanned_height != null) {
            lastSummaryHeight = Math.max(lastSummaryHeight, tipSummary.fully_scanned_height)
          }
        }

        const now0 = performance.now()
        const batchesSinceCheckpoint = batchCount - lastPersistBatch
        const timeSinceCheckpoint = lastPersistTime > 0 ? now0 - lastPersistTime : Infinity
        const shouldCheckpoint =
          hasScannedBatch &&
          (lastPersistBatch === 0 ||
            batchesSinceCheckpoint >= CHECKPOINT_EVERY_N_BATCHES ||
            timeSinceCheckpoint >= CHECKPOINT_FALLBACK_MS)
        if (shouldCheckpoint) {
          lastPersistTime = now0
          lastPersistBatch = batchCount
          const scannedUpTo = Math.min(Math.max(lastJournalRangeEnd, syncBase), latestHeight)
          const etaPre =
            historicDisplayScanned > 0
              ? formatEtaForLog(
                  Math.round(
                    Math.max(0, latestHeight - lastDisplayHeight) /
                      (historicDisplayScanned / historicElapsedMs)
                  )
                )
              : '—'

          await syncJobStore.checkpoint(
            syncWalletId,
            syncNetwork,
            lastPersistedHeight ?? 0,
            batchCount
          )

          if (batchCount % 20 === 0 || timeSinceCheckpoint >= CHECKPOINT_FALLBACK_MS) {
            const elapsedMin = ((performance.now() - startTime) / 60000).toFixed(1)
            logSyncBatch(
              syncLogPrefix,
              `Journal at batch ${batchCount} (~block ${scannedUpTo.toLocaleString()}) | journal ${(journalAccumulatedBytes / 1024 / 1024).toFixed(1)}MB | elapsed ${elapsedMin}min | ETA ${etaPre}`
            )
          }
        }

        const batchT0 = performance.now()
        const previouslyScanned = lastDisplayHeight + scannedBeyondHeight(lastDisplayHeight)
        let batchResult: { rangeStart: number; rangeEnd: number; journalSize: number } | null = null
        try {
          setSyncState({ lastSyncTime: Date.now() })
          publishScanProgress()
          const preparingBatch = batchCount + 1
          // refresh=false reuses the one-time session setup; periodically force a
          // refresh to advance the chain tip and re-pull transparent UTXOs.
          // forceRefreshNext additionally forces it when a prior batch drained
          // below the live tip, so the tail is re-queued and scanned in-session.
          const refreshBatch =
            !sessionSetupDone || forceRefreshNext || batchesSinceRefresh >= REFRESH_EVERY_N
          const prepareBatchSize = getScanBatchSize(
            latestHeight - lastSummaryHeight,
            scanBatchLimit
          )
          forceRefreshNext = false
          lastPrepareWasRefresh = refreshBatch
          logSyncBatch(
            syncLogPrefix,
            `preparing batch ${preparingBatch} (size ${prepareBatchSize}${refreshBatch ? ', refresh' : ''})...`
          )
          if (isCancelled()) {
            aborted = true
            break
          }
          if (shouldYield(options.routine === true)) {
            budgetExhausted = true
            break
          }
          routineBatchDispatched = isSmallRoutineSync
          const preparedBatch = await trace(`background-batch-${++batchAttempt}-roundtrip`, () =>
            core.prepareSyncBatchWithJournal(
              prepareBatchSize,
              syncNetwork,
              syncWalletId,
              refreshBatch,
              signal
            )
          )
          if (preparedBatch === 'interrupted') {
            interruptedBeforeCommit = true
            aborted = true
            break
          }
          if (preparedBatch === 'checkpoint-failed' || preparedBatch === 'refresh-interrupted') {
            hasScannedBatch = false
            snapshotFailed = true
            aborted = true
            break
          }
          if (preparedBatch === 'rewound' || preparedBatch === 'checkpoint-required') {
            hasScannedBatch = false
            journaledScanRanges.length = 0
            setLastPersistedHeight()
            this.clearWalletSummaryCache(syncWalletId)
            try {
              const { summary } = await this.readSyncProgressFromWasm(syncWalletId, core, {
                forSyncDecision: true,
                knownTip: latestHeight
              })
              if (!summary) throw new Error('Wallet checkpoint height is unavailable')
              lastSnapshotHeight = summary.fully_scanned_height
              lastSummaryHeight = lastSnapshotHeight
              lastJournalRangeEnd = lastSnapshotHeight
              lastDisplayHeight = lastSnapshotHeight
              journalAccumulatedBytes = 0
              setLastPersistedHeight(lastSnapshotHeight)
              await syncJobStore.checkpoint(
                syncWalletId,
                syncNetwork,
                lastSnapshotHeight,
                batchCount
              )
            } catch (error) {
              snapshotFailed = true
              await core.markDirty().catch(() => {})
              logger.warn('Could not save updated chain state', syncWalletId, syncAccountId, error)
            }
            if (
              snapshotFailed ||
              preparedBatch === 'checkpoint-required' ||
              isCancelled() ||
              ++consecutiveRewinds >= REORG_STALL_MAX
            ) {
              interruptedBeforeCommit = !snapshotFailed
              aborted = true
              break
            }
            forceRefreshNext = true
            continue
          }
          batchResult = preparedBatch
          if (refreshBatch) sessionSetupDone = true
          batchesSinceRefresh = refreshBatch ? 0 : batchesSinceRefresh + 1
          if (batchResult) {
            consecutiveRewinds = 0
            batchCount++
            hasScannedBatch = true
            journalAccumulatedBytes += batchResult.journalSize || 0
            recordScannedRange(journaledScanRanges, batchResult.rangeStart, batchResult.rangeEnd)
            lastJournalRangeEnd = Math.max(
              lastJournalRangeEnd,
              Math.min(batchResult.rangeEnd - 1, latestHeight)
            )
          }
          if (isCancelled()) {
            logger.log('Sync aborted after batch prepare', syncWalletId, syncAccountId)
            aborted = true
            break
          }
          hasMore = batchResult !== null
          consecutiveErrors = 0
        } catch (batchErr: any) {
          const errMsg = batchErr?.message || String(batchErr)
          const isRpcTimeout =
            errMsg.includes('Offscreen RPC timeout') || errMsg.includes('Worker RPC timeout')
          if (isCancelled()) {
            snapshotFailed = true
            hasScannedBatch = false
            await core.markDirty().catch(() => {})
            aborted = true
            break
          }
          consecutiveErrors++
          if (options.routine || isRpcEndpointError(batchErr)) {
            if (isRpcTimeout) {
              snapshotFailed = true
              await core.markDirty().catch(() => {})
            }
            partialReason = 'network_error'
            throw batchErr
          }
          if (isRpcTimeout && consecutiveErrors <= 2) {
            logger.warn(
              `Batch RPC timeout (${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}), reinitializing worker: ${errMsg}`,
              syncWalletId,
              syncAccountId,
              batchErr
            )
            try {
              await reinitializeSyncCore()
              logger.log('Reinitialized after RPC timeout', syncWalletId, syncAccountId)
              await core.beginSyncSession()
              sessionSetupDone = false
            } catch (reinitErr: any) {
              logger.error(
                `Reinit after timeout failed: ${reinitErr?.message}`,
                syncWalletId,
                syncAccountId,
                reinitErr
              )
            }
            await waitForDelayOrAbort(2000, delaySignal)
            continue
          }
          if (isRpcTimeout) {
            logger.warn(
              `Batch RPC timeout persists after retries, marking interrupted: ${errMsg}`,
              syncWalletId,
              syncAccountId,
              batchErr
            )
            aborted = true
            break
          }

          if (errMsg.includes('Conflicting Tx Locator map entry')) {
            const wallet = this.store.getWallet(syncWalletId)
            const birthdayHeights =
              wallet?.accounts
                .map(account => account.birthdayHeight)
                .filter((height): height is number => Number.isSafeInteger(height) && height > 0) ??
              []

            if (
              birthdayHeights.length > 0 &&
              !this.automaticResyncAttemptedWalletIds.has(syncWalletId)
            ) {
              automaticResync = { birthdayHeight: Math.min(...birthdayHeights) }
              this.automaticResyncAttemptedWalletIds.add(syncWalletId)
              logger.warn(
                `Wallet chain cache conflict detected; automatically resyncing from ${automaticResync.birthdayHeight}`,
                syncWalletId,
                syncAccountId
              )
              throw batchErr
            }

            logger.error(
              'Wallet chain cache conflict remains after automatic recovery',
              syncWalletId,
              syncAccountId,
              batchErr
            )
            partialReason = 'wallet_state_error'
            throw batchErr
          }

          logger.warn(
            `Batch ${batchCount + 1} failed (${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${errMsg}`,
            syncWalletId,
            syncAccountId,
            batchErr
          )

          const isReorgTruncateFailure =
            errMsg.includes('Truncate failed') || errMsg.includes('invalid block height')
          if (isReorgTruncateFailure) {
            logger.warn(
              'WASM reorg rewind failed; quarantining recovery data',
              syncWalletId,
              syncAccountId
            )
            return quarantineJournalAndFail('reorg-rewind-failed')
          }

          const isWorkerLost =
            errMsg.includes('not initialized') ||
            errMsg.includes('channel closed') ||
            errMsg.includes('message channel') ||
            errMsg.includes('message port') ||
            errMsg.includes('panicked') ||
            errMsg.includes('unreachable')
          if (isWorkerLost && consecutiveErrors <= 2) {
            logger.log('Worker/Offscreen lost, reinitializing...', syncWalletId, syncAccountId)
            try {
              await reinitializeSyncCore()
              logger.log('Reinitialized after worker loss', syncWalletId, syncAccountId)
            } catch (reinitErr: any) {
              logger.error(
                `Reinit failed: ${reinitErr?.message}`,
                syncWalletId,
                syncAccountId,
                reinitErr
              )
            }
            await waitForDelayOrAbort(2000, delaySignal)
            continue
          }

          if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
            logger.error(
              'Too many consecutive batch failures, aborting sync',
              syncWalletId,
              syncAccountId,
              batchErr
            )
            partialReason = 'network_error'
            throw batchErr
          }
          setSyncState({ lastSyncTime: Date.now() })
          publishScanProgress()
          await waitForDelayOrAbort(3000, delaySignal)
          continue
        }

        if (!batchResult) {
          const wasmProgress = await trace('background-terminal-summary', () =>
            this.readSyncProgressFromWasm(syncWalletId, core, {
              forSyncDecision: true,
              knownTip: lastSummaryHeight >= syncTargetHeight ? latestHeight : undefined,
              signal
            })
          )
          observeScanProgress(wasmProgress)
          publishScanProgress()

          if (options.routine) {
            if (
              !isSmallRoutineSync &&
              !wasmProgress.dirty &&
              wasmProgress.fullyScanned < wasmProgress.chainTip &&
              !lastPrepareWasRefresh
            ) {
              forceRefreshNext = true
              hasMore = true
              continue
            }
            budgetExhausted = wasmProgress.dirty || wasmProgress.fullyScanned < syncTargetHeight
            break
          }

          if (!wasmProgress.dirty && wasmProgress.fullyScanned >= syncTargetHeight) break

          const stallKey = `${wasmProgress.fullyScanned}:${wasmProgress.chainTip}`
          if (stallKey === lastStallKey) {
            stallCount++
          } else {
            stallCount = 0
            lastStallKey = stallKey
          }
          if (stallCount >= REORG_STALL_MAX) {
            logger.warn(
              '[SYNC STALL] sync loop made no progress, stopping as partial',
              syncWalletId,
              syncAccountId
            )
            partialReason = 'sync_stall'
            break
          }

          if (wasmProgress.fullyScanned < wasmProgress.chainTip) {
            // A refresh=false batch only drains ranges queued at the last session
            // setup, so a null here means the live tip advanced mid-scan, not that
            // we synced. Re-run session setup once to re-queue the tail and scan it
            // through the proven journal path; this converges long historical syncs
            // to the tip in-session. Only when a refreshing batch itself returns
            // null-while-behind (or repeated no-progress trips the stall guard) do
            // we fall through to the SDK single-batch safety net below.
            if (!lastPrepareWasRefresh) {
              forceRefreshNext = true
              hasMore = true
              logger.log(
                `Journal drained below tip (scanned=${wasmProgress.fullyScanned}, tip=${wasmProgress.chainTip}); forcing session refresh to catch tail`,
                syncWalletId,
                syncAccountId
              )
              continue
            }
            logger.warn(
              `No journal scan range returned but wallet is not synced (scanned=${wasmProgress.fullyScanned}, tip=${wasmProgress.chainTip}); trying SDK syncNextBatch fallback`,
              syncWalletId,
              syncAccountId
            )
            let fallbackProcessed = false
            try {
              fallbackProcessed = await withTimeout(
                core.syncNextBatch(
                  getScanBatchSize(wasmProgress.chainTip - lastSummaryHeight, scanBatchLimit)
                ),
                WALLET_CONFIG.SYNC.FALLBACK_SYNC_TIMEOUT_MS,
                'syncNextBatch fallback'
              )
            } catch (err) {
              if (err instanceof TimeoutError) {
                // A stuck fallback holds the single-thread worker queue and would
                // poison every finalization RPC. Force-recreate the worker (mark
                // unhealthy first so the recreate isn't skipped) so the partial
                // stop can persist/read cleanly; the next session rescans the tail
                // via the journal path.
                logger.warn(
                  `syncNextBatch fallback timed out after ${WALLET_CONFIG.SYNC.FALLBACK_SYNC_TIMEOUT_MS}ms; recreating worker and stopping as partial`,
                  syncWalletId,
                  syncAccountId
                )
                markWalletWorkerUnhealthy(syncWalletId)
                await getWorkerClient(syncWalletId)
                  .forceRecreateWorkerIfNeeded()
                  .catch(() => {})
                partialReason = 'fallback_timeout'
                break
              }
              logger.warn(
                `syncNextBatch fallback failed: ${err instanceof Error ? err.message : err}`,
                syncWalletId,
                syncAccountId
              )
            }
            const afterFallback = await this.readSyncProgressFromWasm(syncWalletId, core, {
              forSyncDecision: true
            })
            observeScanProgress(afterFallback)
            publishScanProgress()

            if (!afterFallback.dirty && afterFallback.fullyScanned >= syncTargetHeight) {
              break
            }
            if (fallbackProcessed && afterFallback.fullyScanned < afterFallback.chainTip) {
              hasMore = true
              continue
            }
          }

          break
        }

        const batchMs = performance.now() - batchT0

        let verifiedBatchHeight: number | undefined
        try {
          const postBatchWasm = await this.readSyncProgressFromWasm(syncWalletId, core, {
            forSyncDecision: true,
            knownTip: latestHeight
          })
          observeScanProgress(postBatchWasm)
          if (!postBatchWasm.dirty) {
            verifiedBatchHeight = postBatchWasm.summary?.fully_scanned_height
          }
        } catch {
          /* keep the last verified height */
        }

        const scannedBeyond = scannedBeyondHeight(lastDisplayHeight)
        const displayDelta = Math.max(0, lastDisplayHeight + scannedBeyond - previouslyScanned)

        if (displayDelta > 0 && batchMs >= MIN_BATCH_MS_FOR_ETA) {
          historicElapsedMs += batchMs
          historicDisplayScanned += displayDelta
        }

        let etaMs: number | null = null
        if (hasMore && historicDisplayScanned > 0 && batchCount >= 2) {
          const blocksPerMs = historicDisplayScanned / historicElapsedMs
          etaMs =
            blocksPerMs > 0
              ? Math.round(
                  Math.max(0, latestHeight - lastDisplayHeight - scannedBeyond) / blocksPerMs
                )
              : null
        }
        const etaDisplay = etaMs != null ? formatEtaForLog(etaMs) : '—'
        const batchSec = (batchMs / 1000).toFixed(1)

        logSyncBatch(
          syncLogPrefix,
          `batch ${batchCount} | ${progressAt(lastDisplayHeight)}% | block ${lastDisplayHeight.toLocaleString()} / ${latestHeight.toLocaleString()} | ${batchSec}s | ETA ${etaDisplay}`
        )

        if (showSyncUi) {
          publishScanProgress(lastDisplayHeight >= latestHeight ? null : etaMs)
        } else if (isSilentSync) {
          setSyncState({
            currentHeight: lastDisplayHeight,
            latestHeight,
            syncProgress: silentSyncProgress,
            isSyncing: false
          })
        }

        if (hasMore && !options.routine) {
          const journalBatches = await this.getJournalBatchCount(syncWalletId)
          if (journalBatches >= JOURNAL_CHECKPOINT_BATCHES) {
            try {
              await this.persistWalletDbDuringSync(syncWalletId)
              setLastPersistedHeight(verifiedBatchHeight)
              lastSnapshotHeight = lastSummaryHeight
              await clearJournalEntries(syncNetwork, syncWalletId)
              logSyncPersisted(
                syncLogPrefix,
                `checkpoint | journal_batches=${journalBatches} | batch=${batchCount}`
              )
            } catch (checkpointErr) {
              const msg =
                checkpointErr instanceof Error ? checkpointErr.message : String(checkpointErr)
              logger.warn(
                `Journal checkpoint failed, journal preserved: ${msg}`,
                syncWalletId,
                syncAccountId,
                checkpointErr
              )
            }
            if (startedWithSyncedBalance && !isCancelled()) {
              await this.refreshBalances(syncWalletId, {
                canApply: () => !isCancelled()
              }).catch(() => {})
            }
          }
        }
      }

      if (syncSessionActive) {
        await trace('background-end-session', () => core.endSyncSession()).catch(() => {})
        syncSessionActive = false
      }

      let flushFailed = false
      let flushedHeight: number | undefined
      if (hasScannedBatch && (options.routine || !(aborted || isCancelled()))) {
        try {
          flushedHeight = await this.flushJournalAndGetScannedHeight(
            syncWalletId,
            syncAccountId,
            core,
            syncNetwork,
            debugRequestId
          )
          lastSummaryHeight = Math.max(lastSummaryHeight, flushedHeight ?? 0)
          lastDisplayHeight = Math.max(lastDisplayHeight, Math.min(lastSummaryHeight, latestHeight))
        } catch (flushErr) {
          flushFailed = true
          const flushMsg = flushErr instanceof Error ? flushErr.message : String(flushErr)
          logger.warn(
            `Journal flush before persist failed: ${flushMsg}`,
            syncWalletId,
            syncAccountId,
            flushErr
          )
        }
      }

      if (aborted || isCancelled()) {
        let abortHeight = Math.min(Math.max(lastSummaryHeight, syncBase), latestHeight)
        const durableRoutineProgress = options.routine && !snapshotFailed && !flushFailed
        let persistedOnAbort = durableRoutineProgress
        if (hasScannedBatch && durableRoutineProgress && flushedHeight !== undefined) {
          setLastPersistedHeight(flushedHeight)
        }
        if (hasScannedBatch && !options.routine && !snapshotFailed) {
          try {
            const committedHeight = await withTimeout(
              trace('background-commit-checkpoint', () =>
                getWorkerClient(syncWalletId).commitSyncCheckpoint(syncNetwork)
              ),
              30_000,
              'commit interrupted sync checkpoint'
            )
            setLastPersistedHeight(committedHeight)
            abortHeight = Math.min(committedHeight, latestHeight)
            persistedOnAbort = true
            logSyncPersisted(syncLogPrefix, `abort | fully_scanned=${committedHeight}`)
          } catch (error) {
            logger.warn(
              'Snapshot failed on abort, journal preserved',
              syncWalletId,
              syncAccountId,
              error
            )
          }
        }
        if (hasScannedBatch && !persistedOnAbort) {
          await core.markDirty().catch(() => {})
          logger.warn(
            'Marked wallet dirty after abort without snapshot',
            syncWalletId,
            syncAccountId
          )
        }
        const checkpointHeight = persistedOnAbort ? abortHeight : lastSnapshotHeight
        const pausedAtKnownCheckpoint =
          !snapshotFailed &&
          (hasScannedBatch ? persistedOnAbort : !flushFailed && interruptedBeforeCommit)
        await syncJobStore
          .upsert(syncWalletId, syncNetwork, {
            lastPersistedHeight: lastPersistedHeight ?? 0,
            status: pausedAtKnownCheckpoint ? 'paused' : 'interrupted',
            batchCount,
            ...(options.routine ? { resumeOnStartup: false } : {})
          })
          .catch(() => {})
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress: isSilentSync
            ? silentSyncProgress
            : progressAt(checkpointHeight, latestHeight, persistedOnAbort),
          currentHeight: checkpointHeight,
          latestHeight,
          etaMs: null
        })
        return { status: hasScannedBatch ? 'partial' : 'aborted' }
      }

      let finalWasmProgress: {
        fullyScanned: number
        chainTip: number
        dirty: boolean
        summary: WalletSummaryCacheEntry['summary']
      } | null = null
      try {
        finalWasmProgress = await trace('background-final-summary', () =>
          this.readSyncProgressFromWasm(syncWalletId, core, {
            forSyncDecision: true,
            knownTip: lastSummaryHeight >= syncTargetHeight ? latestHeight : undefined,
            signal
          })
        )
        latestHeight = Math.max(latestHeight, finalWasmProgress.chainTip)
      } catch {
        /* use loop values */
      }

      const dirtyAtEnd = finalWasmProgress?.dirty === true
      const finalScannedHeight =
        !dirtyAtEnd && finalWasmProgress?.summary ? finalWasmProgress.fullyScanned : 0
      const finalHeight = finalScannedHeight > 0 ? finalScannedHeight : lastDisplayHeight
      const observedTipHeight = latestHeight
      // New blocks observed during finalization belong to the next incremental sync.
      // A rewind or failed journal flush still leaves this job partial.
      const isActuallyComplete =
        finalScannedHeight > 0 && !snapshotFailed && !flushFailed && finalHeight >= syncTargetHeight

      if (!isActuallyComplete) {
        const partialHeight = Math.max(finalHeight, syncBase)
        const partialProgress = isSilentSync
          ? silentSyncProgress
          : progressAt(
              partialHeight,
              observedTipHeight,
              !dirtyAtEnd && !snapshotFailed && !flushFailed
            )
        // Wallet was invalidated by an external tx catch-up (markDirty);
        // this is not a real stall - the next foreground sync will recover
        // automatically. Avoid surfacing "Sync paused" to the user.
        const reason = dirtyAtEnd || budgetExhausted ? undefined : (partialReason ?? 'sync_stall')

        // Persist the just-replayed in-memory state so a partial stop (e.g. the
        // chain tip advanced during the final journal replay) resumes from
        // `finalHeight` instead of discarding the whole scan. Without this, the
        // next foreground sync finds a pending journal but no DB snapshot and
        // restarts from the sync base. Skip when dirty: in-memory state is then
        // unreliable and the preserved journal drives recovery.
        if (hasScannedBatch && !dirtyAtEnd && !snapshotFailed && !flushFailed) {
          try {
            await Promise.race([
              this.persistWalletDbDuringSync(syncWalletId, debugRequestId),
              new Promise<never>((_, rej) =>
                setTimeout(() => rej(new Error('persist timeout on partial')), 30_000)
              )
            ])
            setLastPersistedHeight(finalWasmProgress?.summary?.fully_scanned_height)
            await trace('background-clear-journal', () =>
              clearJournalEntries(syncNetwork, syncWalletId)
            ).catch(() => {})
            this.clearWalletSummaryCache(syncWalletId)
            logSyncPersisted(
              syncLogPrefix,
              `partial | fully_scanned=${finalHeight} / ${observedTipHeight} | journal cleared`
            )
          } catch (persistErr: any) {
            logger.warn(
              `Snapshot failed on partial stop, journal preserved: ${persistErr?.message || String(persistErr)}`,
              syncWalletId,
              syncAccountId,
              persistErr
            )
          }
        }

        logger.warn(
          `Sync stopped before chain tip (scanned=${finalHeight}, tip=${observedTipHeight})${
            dirtyAtEnd
              ? ' due to dirty wallet, will recover on next sync'
              : '; keeping partial progress'
          }`,
          syncWalletId,
          syncAccountId
        )
        await syncJobStore
          .upsert(syncWalletId, syncNetwork, {
            lastPersistedHeight: lastPersistedHeight ?? 0,
            status: 'interrupted',
            batchCount,
            ...(budgetExhausted ? { resumeOnStartup: false } : {}),
            ...(reason ? { reason } : {})
          })
          .catch(() => {})
        setSyncState({
          isSyncing: false,
          syncProgress: partialProgress,
          currentHeight: partialHeight,
          latestHeight: observedTipHeight,
          etaMs: null,
          syncReason: reason ?? null
        })
        this.updateSyncProgressForWallet(syncWalletId, {
          isSyncing: false,
          syncProgress: partialProgress,
          currentHeight: partialHeight,
          latestHeight: observedTipHeight,
          etaMs: null,
          syncReason: reason ?? null
        })
        return {
          status: 'partial',
          reason
        }
      }

      lastDisplayHeight = finalHeight
      publishScanProgress(null, syncTargetHeight)
      const pendingZcashTxAtEnd = await hasPendingZcashTxForWallet(syncWalletId)
      const pendingJournalAtEnd = await this.hasPendingJournal(syncWalletId)
      const skipFinalPersist =
        totalRange <= 10 &&
        lastPersistedHeight === finalHeight &&
        !syncNeedsSettlement &&
        !pendingZcashTxAtEnd &&
        !pendingJournalAtEnd
      let smallSyncPendingJournal = false
      let finalPersistFailed = false
      if (!snapshotFailed && !flushFailed) {
        if (skipFinalPersist) {
          logger.log('skip final persist for small sync', syncWalletId, syncAccountId)
          smallSyncPendingJournal = await this.hasPendingJournal(syncWalletId)
        } else {
          try {
            await this.persistWalletDbDuringSync(syncWalletId, debugRequestId)
            setLastPersistedHeight(finalWasmProgress?.summary?.fully_scanned_height)
            await trace('background-clear-journal', () =>
              clearJournalEntries(syncNetwork, syncWalletId)
            ).catch(() => {})
            this.clearWalletSummaryCache(syncWalletId)
            logSyncPersisted(
              syncLogPrefix,
              `complete | block ${finalHeight} / ${syncTargetHeight} | journal cleared`
            )
          } catch (e: any) {
            finalPersistFailed = true
            logger.warn(
              `Final snapshot failed, journal preserved for recovery: ${e?.message || String(e)}`,
              syncWalletId,
              syncAccountId,
              e
            )
          }
        }
      } else {
        logger.log(
          'Journal-only mode: journal preserved for recovery on next restart',
          syncWalletId
        )
      }

      const shouldKeepJobInterrupted = shouldMarkSyncJobInterrupted({
        snapshotFailed,
        flushFailed,
        finalPersistFailed,
        skippedFinalPersist: skipFinalPersist,
        hasPendingJournal: smallSyncPendingJournal
      })
      if (shouldKeepJobInterrupted) {
        await syncJobStore
          .markInterrupted(syncWalletId, syncNetwork, lastPersistedHeight ?? 0)
          .catch(() => {})
      } else {
        await syncJobStore
          .markCompleted(syncWalletId, syncNetwork, lastPersistedHeight ?? 0, syncTargetHeight)
          .catch(() => {})
        await trace('background-final-balance-refresh', async () =>
          options.refreshBalancesBeforeCompletion?.()
        )
      }
      const outcomeStatus = shouldKeepJobInterrupted ? 'partial' : 'completed'
      const finalProgress = shouldKeepJobInterrupted ? 99 : 100
      const totalMs = Math.round(performance.now() - startTime)
      const totalSec = (totalMs / 1000).toFixed(1)
      const totalMin = (totalMs / 60000).toFixed(2)

      logSyncDone(
        syncLogPrefix,
        `${outcomeStatus.toUpperCase()} 0%→${finalProgress}% in ${totalMin}min (${totalSec}s) | ${batchCount} batches | scanned ${finalHeight}/${syncTargetHeight} (tip ${observedTipHeight})`
      )
      logger.info(
        `Sync ${outcomeStatus} (took ${totalMin}min / ${totalSec}s, ${batchCount} batches, scanned ${finalHeight}/${syncTargetHeight}, tip ${observedTipHeight})`,
        syncWalletId,
        syncAccountId
      )
      setSyncState({ lastSyncTime: Date.now(), etaMs: null })
      if (finalHeight > 0) {
        setSyncState({ currentHeight: finalHeight, latestHeight: observedTipHeight })
      }

      this.updateSyncProgressForWallet(syncWalletId, {
        isSyncing: false,
        syncProgress: finalProgress,
        currentHeight: finalHeight,
        latestHeight: observedTipHeight,
        syncReason: shouldKeepJobInterrupted ? 'sync_stall' : null
      })
      this.automaticResyncAttemptedWalletIds.delete(syncWalletId)
      return { status: outcomeStatus }
    } catch (e) {
      if (automaticResync) {
        logger.warn('Current sync stopped for automatic wallet resync', syncWalletId, syncAccountId)
        return { status: 'aborted' }
      }
      logger.error('Failed:', syncWalletId, syncAccountId, e)
      if (!snapshotFailed && partialReason !== 'wallet_state_error') {
        try {
          await this.persistWalletDbDuringSync(syncWalletId)
          setLastPersistedHeight()
          await clearJournalEntries(syncNetwork, syncWalletId).catch(() => {})
        } catch {}
      }
      await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
      publishSyncFailure(partialReason ?? 'network_error')
      return {
        status: 'failed',
        error: e instanceof Error ? e.message : String(e),
        reason: partialReason ?? 'network_error'
      }
    } finally {
      if (syncSessionActive) {
        await trace('background-end-session', () => core.endSyncSession()).catch(() => {})
      }
      logDebugTiming(debugRequestId, 'background-sync-total', invocationStartedAt)
      this.activeSyncWalletIds.delete(syncWalletId)
      setSyncState({ isSyncing: false, etaMs: null })
      if (automaticResync) {
        try {
          await this.resyncZcashWallet(
            syncWalletId,
            syncAccountId,
            automaticResync.birthdayHeight,
            {
              automatic: true
            }
          )
        } catch (resyncError) {
          const message = resyncError instanceof Error ? resyncError.message : String(resyncError)
          logger.error(
            `Automatic wallet resync failed: ${message}`,
            syncWalletId,
            syncAccountId,
            resyncError
          )
          await syncJobStore.markFailed(syncWalletId, syncNetwork).catch(() => {})
          this.updateSyncProgressForWallet(syncWalletId, {
            isSyncing: false,
            syncProgress: 0,
            syncReason: 'wallet_state_error'
          })
        }
      }
      logger.log('Done', syncWalletId, syncAccountId)
    }
  }

  async assertWasmAccountInvariant(walletId: string): Promise<void> {
    const core = this.walletCores.get(walletId)
    if (!core?.hasWasmInitialized()) return

    const accountIds = await core.getAllAccountIds()
    if (!accountIds.length) return

    const byDerivation = new Map<number, number[]>()
    for (const id of accountIds) {
      const hdIndex = await core.getAccountHdIndex(id)
      if (hdIndex === null) continue
      const list = byDerivation.get(hdIndex) ?? []
      list.push(id)
      byDerivation.set(hdIndex, list)
    }

    for (const [derivation, ids] of byDerivation) {
      if (ids.length <= 1) continue
      ids.sort((a, b) => a - b)
      const msg =
        `Duplicate WASM accounts for derivation ${derivation}: ${ids.join(', ')}. ` +
        `Resync wallet to fix corrupted state.`
      logger.error(msg, walletId)
      throw new Error(msg)
    }
  }

  async refreshBalances(
    walletId: string,
    options?: {
      canApply: () => boolean
      discovered?: { accountId: string; projection: BonsaiAccountProjection }
    }
  ): Promise<void> {
    if (options && !options.canApply()) return
    const wallet = this.store.getWallet(walletId)
    if (
      !wallet?.accounts.some(account => isAccountNetworkEnabled(account, this.network, 'zcash'))
    ) {
      return
    }
    const core = this.walletCores.get(walletId)
    if (!core || !core.hasAccount()) {
      logger.log('WalletCore not ready, skipping balance refresh', walletId)
      return
    }

    try {
      const summary = await core.getWalletSummary({ requireFresh: true })

      if (options && !options.canApply()) return

      if (!summary?.account_balances) {
        logger.warn('No account_balances in summary', walletId)
        return
      }

      const wallet = this.store.getWallet(walletId)
      if (!wallet) return

      const accountBalances = summary.account_balances as Array<
        [
          number,
          {
            sapling_balance: number
            orchard_balance: number
            ironwood_balance?: number
            unshielded_balance: number
            sapling_pending_balance?: number
            orchard_pending_balance?: number
            ironwood_pending_balance?: number
            unshielded_pending_balance?: number
            sapling_total_balance?: number
            orchard_total_balance?: number
            ironwood_total_balance?: number
            unshielded_total_balance?: number
            spendable_balance?: number
            pending_balance?: number
            total_balance?: number
          }
        ]
      >

      logger.log(
        `Refreshing balances from summary, ${accountBalances.length} accounts in WASM`,
        walletId
      )
      logger.log(
        `Plugin accounts: ${wallet.accounts.map(a => `${a.id.slice(0, 6)}:idx${a.derivationIndex}`).join(', ')}`,
        walletId
      )

      await this.assertWasmAccountInvariant(walletId)
      if (options && !options.canApply()) return

      const updatedAccountIds = new Set<string>()

      for (const [wasmAccountId, wasmBalance] of accountBalances) {
        let derivationIndex: number | null = null
        try {
          const preMatched = wallet.accounts.find(a => {
            const mapping = this.getAccountMapping(walletId, a.id)
            return mapping?.wasmAccountId === wasmAccountId
          })
          if (preMatched) {
            const mapping = this.getAccountMapping(walletId, preMatched.id)!
            derivationIndex = mapping.hdIndex
          } else {
            derivationIndex = await core.getAccountHdIndex(wasmAccountId)
          }
          const zatoshis =
            wasmBalance.orchard_balance +
            (wasmBalance.ironwood_balance ?? 0) +
            wasmBalance.sapling_balance +
            wasmBalance.unshielded_balance
          const matchedAccount = wallet.accounts.find(
            a => a.derivationIndex === Number(derivationIndex)
          )
          logger.log(
            `WASM AccountId ${wasmAccountId} → derivation ${derivationIndex}, balance: ${zatoshis} zatoshis`,
            walletId,
            matchedAccount?.id
          )
        } catch {
          logger.warn(`Failed to get HD index for WASM account ${wasmAccountId}:`, walletId)
          continue
        }

        if (derivationIndex === null) {
          logger.warn(`WASM account ${wasmAccountId} has no HD index`, walletId)
          continue
        }

        const matchedAccount = wallet.accounts.find(
          a => a.derivationIndex === Number(derivationIndex)
        )
        if (!matchedAccount) {
          logger.log(
            `WASM account ${wasmAccountId} (derivation ${derivationIndex}) not found in wallet metadata, skipping`,
            walletId
          )
          continue
        }
        if (!isAccountNetworkEnabled(matchedAccount, this.network, 'zcash')) continue

        if (options && !options.canApply()) return

        this.setAccountMapping(walletId, matchedAccount.id, wasmAccountId, Number(derivationIndex))

        if (updatedAccountIds.has(matchedAccount.id)) {
          const msg =
            `Duplicate WASM accounts for derivation ${derivationIndex}. ` +
            `Resync wallet to fix corrupted state.`
          logger.error(msg, walletId, matchedAccount.id)
          throw new Error(msg)
        }

        const bonsaiAccount =
          options?.discovered?.accountId === matchedAccount.id
            ? options.discovered.projection
            : this.accountDataStore.balances.get(
                buildAccountKey(this.network, walletId, matchedAccount.id)
              )?.bonsaiAccount
        const balance = mapWasmAccountBalanceToZcashBalance(
          wasmBalance satisfies WasmAccountBalanceSummary,
          bonsaiAccount
        )
        if (bonsaiAccount) balance.bonsaiAccount = bonsaiAccount

        if (typeof __DEBUG_LOGS__ !== 'undefined' && __DEBUG_LOGS__) {
          console.log(
            logger.getPrefix(walletId, matchedAccount.id),
            '[Local only]',
            `[refreshBalances] Formatted balance: transparent=${balance.transparent}, ` +
              `shielded=${balance.shielded}, total=${balance.total}, spendable=${balance.spendable}, available=${balance.available}, ` +
              `pending=${balance.pending?.total ?? '0'}`
          )
        }

        this.setBalanceFor(walletId, matchedAccount.id, balance, summary.fully_scanned_height)
        updatedAccountIds.add(matchedAccount.id)

        const zecValue = Number(balance.total)
        logger.log(
          `Balance updated for account (derivation ${derivationIndex}): ${zecValue} ZEC`,
          walletId,
          matchedAccount.id
        )

        this.broadcastBalanceUpdate(walletId, matchedAccount.id, balance)
      }
    } catch (e) {
      logger.error('Failed to refresh balances from summary:', walletId)
    }
  }

  private clearPersistedScanHeight(walletId: string, network: Network): void {
    const state = this.accountDataStore.getWalletSyncState(network, walletId)
    if (state.lastPersistedHeight === undefined) return
    this.accountDataStore.setWalletSyncStateFor(network, walletId, {
      lastPersistedHeight: undefined
    })
    if (network !== this.network) return
    this.broadcastSyncProgress({
      walletId,
      isSyncing: state.isSyncing,
      syncProgress: state.syncProgress,
      lastPersistedHeight: null
    })
  }

  private broadcastSyncProgress(data: {
    isSyncing: boolean
    syncProgress: number
    currentHeight?: number
    lastPersistedHeight?: number | null
    latestHeight?: number
    balance?: ZcashBalance
    walletId?: string
    accountId?: string
    etaMs?: number | null
    syncReason?: SyncReason | null
  }): void {
    chrome.runtime
      .sendMessage({ type: 'SYNC_PROGRESS', network: this.network, ...data })
      .catch(() => {})
  }
}

export const backgroundZcashWalletRuntime = new BackgroundZcashWalletRuntime()
