import { logger } from '@/lib/logger'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import { WALLET_CONFIG, ZCASH_CONFIRMATIONS } from '@/config/wallet'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/infrastructure/chains/runtime-network'
import {
  getBlockCount,
  type TxLookup,
  type ZcashConfirmationRpc
} from '@/infrastructure/chains/zcash/zcash-node-rpc'
import { getTrustedChainAdapter } from '../index'
import {
  decideMonitorSignal,
  isExpiredAtTip,
  shouldRestoreZcashOriginMonitor,
  type MonitorAction
} from '../../transactions/tx-monitor-policy'
import { DEFAULT_EXPIRY_DELTA_BLOCKS } from '@/config/fee'
import { finalizeTxCatchUp, parseAccountKey } from '../../transactions/tx-sync'
import { syncScheduler } from '../../sync/sync-scheduler'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { isWalletSettlementComplete, needsReceiveBalanceRefresh } from '@/lib/wallet-settlement'
import { loadTransactions } from '@/lib/indexed-db'
import type { TransactionStatusUpdatedMessage } from '@/types/transaction-messages'
import {
  isMinedZcashHeight,
  isRecoverableZcashFailure,
  type ZcashConfirmation
} from '@/lib/transaction-status'
import type { Network, TransactionDetail, TransactionType } from '@/types'
import { isIntentsSettledTransaction } from '@/core/transactions/cross-chain-transaction'
import type { AccountScope } from '@/core/wallet/account-scope'
import {
  buildAccountKey,
  isAccountScopeForNetwork,
  resolveAccountScope
} from '@/core/wallet/account-scope'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { hasRecentMempoolReceive } from './zcash-mempool-activity'
import type { ActivityScope } from '@/core/activity'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore, waitForHydration } from '@/store/wallet-store'
import { getZcashDestinationCatchUpThreshold } from '@/core/swap/intents-progress'
import { deliverTerminalNotificationAndRemoveTask } from '../../transactions/tx-monitor-finalization'

export interface PendingZcashTx extends AccountScope {
  txHash: string
  transactionId: string
  amount?: string
  type?: TransactionType
  startTime: number
  expiryHeight?: number
  fromType?: TransactionDetail['fromType']
  settlementPending?: boolean
  requiredScanHeight?: number
  notificationPending?: boolean
  destinationCatchUpConfirmations?: number
}

export async function computeExpiryHeight(
  getTip: () => Promise<number>
): Promise<number | undefined> {
  try {
    const tip = await getTip()
    if (!Number.isSafeInteger(tip) || tip <= 0) return undefined
    const targetHeight = tip + 1
    return targetHeight + DEFAULT_EXPIRY_DELTA_BLOCKS
  } catch {
    return undefined
  }
}

const STORAGE_KEY = 'pending_zcash_transactions'
export const ZCASH_TRANSACTION_MONITOR_ALARM = 'zcash-tx-monitor-alarm'
const TAG = '[ZcashTxMonitor]'

const { TX_MONITOR_POLL_MS, TIMEOUT_MS, EXPIRY_BUFFER_BLOCKS } = WALLET_CONFIG.ZCASH_TX_MONITOR

const POLL_DELAY_MIN = TX_MONITOR_POLL_MS / 60000

export class ZcashTxMonitor {
  private pendingTxs: Map<string, PendingZcashTx> = new Map()
  private receiveTargets = new Map<string, { walletId: string; height: number; until: number }>()
  private finalizing = new Set<string>()
  private destinationCatchUpInFlight = new Set<string>()
  private storageWrite: Promise<void> = Promise.resolve()

  async init() {
    await this.loadFromStorage()
    this.scheduleNextCheck()
  }

  async loadLocalReceiptContext({ keyDomainId: walletId, accountId }: ActivityScope) {
    const { getAccount } = useWalletStore.getState()
    const account = getAccount(walletId, accountId)
    if (!account || !isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')) return
    const keys = new Set<string>()
    for (const tx of this.pendingTxs.values()) {
      if (
        tx.walletId === walletId &&
        tx.accountId !== accountId &&
        tx.type === 'send' &&
        this.isCurrentNetworkTransaction(tx) &&
        getAccount(walletId, tx.accountId)
      )
        keys.add(tx.accountKey)
    }
    const histories = await Promise.all([...keys].map(key => loadTransactions(key).catch(() => [])))
    return {
      account,
      bonsai: useAccountDataStore.getState().getBalance(DEFAULT_NETWORK, walletId, accountId)
        ?.bonsaiAccount,
      siblingSends: histories
        .flat()
        .filter(tx => tx.type === 'send' && this.pendingTxs.get(tx.txHash)?.transactionId === tx.id)
    }
  }

  observeReceives(
    { accountKey, walletId }: AccountScope,
    transactions: readonly TransactionDetail[]
  ) {
    let height = 0
    let until = 0
    for (const tx of transactions) {
      if (tx.type !== 'receive' || tx.network !== DEFAULT_NETWORK || tx.status === 'failed')
        continue
      if (isMinedZcashHeight(tx.blockHeight)) {
        height = Math.max(height, tx.blockHeight + ZCASH_CONFIRMATIONS - 1)
      } else if (
        (tx.status === 'pending' || tx.status === 'confirming') &&
        tx.timestamp <= Date.now()
      ) {
        until = Math.max(until, tx.timestamp + WALLET_CONFIG.SYNC.UNMINED_RECEIVE_SYNC_MS)
      }
    }
    this.receiveTargets.set(accountKey, { walletId, height, until })
  }

  async hasActiveTransactions(
    network: Network,
    walletId: string,
    scannedHeight: number,
    now: number,
    hasUnlockSession: boolean
  ) {
    const { getCurrentWallet, currentAccountId } = useWalletStore.getState()
    const wallet = getCurrentWallet()
    if (!wallet || wallet.id !== walletId || network !== DEFAULT_NETWORK) return false
    const accountIds = new Set(
      wallet.accounts
        .filter(account => isAccountNetworkEnabled(account, network, 'zcash'))
        .map(account => account.id)
    )
    if (hasUnlockSession && currentAccountId && accountIds.has(currentAccountId)) {
      const balance = useAccountDataStore.getState().getBalance(network, walletId, currentAccountId)
      if (Number(balance?.bonsaiAccount?.pendingZats) > 0) return true
    }
    const olderMonitors = new Map<string, Set<string>>()
    for (const tx of this.pendingTxs.values()) {
      if (
        tx.walletId !== walletId ||
        !accountIds.has(tx.accountId) ||
        !this.isCurrentNetworkTransaction(tx) ||
        tx.notificationPending
      )
        continue
      if (now - tx.startTime < TIMEOUT_MS) return true
      const ids = olderMonitors.get(tx.accountKey) ?? new Set<string>()
      ids.add(tx.transactionId)
      olderMonitors.set(tx.accountKey, ids)
    }
    for (const accountId of accountIds) {
      const accountKey = buildAccountKey(network, walletId, accountId)
      const monitoredIds = olderMonitors.get(accountKey)
      if (monitoredIds || !this.receiveTargets.has(accountKey)) {
        const history = await loadTransactions(accountKey)
        if (monitoredIds && history.some(tx => monitoredIds.has(tx.id))) return true
        if (!this.receiveTargets.has(accountKey))
          this.observeReceives({ accountKey, walletId, accountId }, history)
      }
      const target = this.receiveTargets.get(accountKey)
      if (!target) continue
      if (scannedHeight < target.height) return true
      if (
        hasUnlockSession &&
        accountId === currentAccountId &&
        this.needsReceiveBalanceSync(network, walletId, accountId, target, now)
      )
        return true
      if (now < target.until) return true
    }
    return hasUnlockSession && hasRecentMempoolReceive(network, walletId, accountIds, now)
  }

  private needsReceiveBalanceSync(
    network: Network,
    walletId: string,
    accountId: string,
    target: { height: number; until: number },
    now: number
  ): boolean {
    const data = useAccountDataStore.getState()
    const balance = data.getBalance(network, walletId, accountId)
    const { balanceHeight, receiveRetry } = data.getSyncState(network, walletId, accountId)
    if (!needsReceiveBalanceRefresh(balance, balanceHeight, target.height)) {
      if (receiveRetry)
        data.setSyncStateFor(network, walletId, accountId, { receiveRetry: undefined })
      return false
    }
    const deadline = now + WALLET_CONFIG.SYNC.UNMINED_RECEIVE_SYNC_MS
    if (receiveRetry?.target === target.height && receiveRetry.until <= deadline) {
      return now < receiveRetry.until
    }
    const until = target.until > now ? Math.min(target.until, deadline) : deadline
    data.setSyncStateFor(network, walletId, accountId, {
      receiveRetry: { target: target.height, until }
    })
    return true
  }

  async recoverUncertainSend(
    scope: AccountScope,
    transactionId: string,
    result: { txId: string; txIds?: string[] }
  ): Promise<void> {
    const { walletId, accountId } = scope
    await transactionRecorder
      .recordUncertainSend(scope, transactionId, result)
      .catch(() => logger.error('Uncertain broadcast could not be recorded', walletId, accountId))
    void this.restoreStuckWithdrawals([scope]).catch(() =>
      logger.warn('Transaction monitoring deferred', walletId, accountId)
    )
    void backgroundZcashWalletRuntime
      .refreshTransactionHistoryFromWasm(walletId, accountId, { localOnly: true })
      .catch(() => logger.warn('Transaction history refresh deferred', walletId, accountId))
  }

  /**
   * Recovers missing tasks from durable origin and Zcash-destination records
   * after a restart or an interrupted monitor storage write.
   */
  async restoreStuckWithdrawals(accountScopes: AccountScope[]): Promise<void> {
    await this.storageWrite
    const alreadyMonitored = new Set(this.pendingTxs.keys())
    let added = 0

    for (const accountScope of accountScopes) {
      try {
        const { accountKey } = accountScope
        const txs = await loadTransactions(accountKey)
        this.observeReceives(accountScope, txs)
        for (const tx of txs) {
          if (shouldRestoreZcashOriginMonitor(tx) && !alreadyMonitored.has(tx.txHash)) {
            this.pendingTxs.set(tx.txHash, {
              txHash: tx.txHash,
              ...accountScope,
              transactionId: tx.id,
              amount: tx.amount,
              type: tx.type,
              startTime: tx.timestamp,
              expiryHeight: tx.expiryHeight
            })
            alreadyMonitored.add(tx.txHash)
            added++
          }
          if (
            (tx.type === 'withdraw' || tx.type === 'claim' || tx.type === 'swap') &&
            (tx.status === 'relay_confirmed' || tx.status === 'confirming') &&
            tx.destinationTxHash &&
            !alreadyMonitored.has(tx.destinationTxHash)
          ) {
            const entry: PendingZcashTx = {
              txHash: tx.destinationTxHash,
              ...accountScope,
              transactionId: tx.id,
              amount: tx.amount,
              type: tx.type === 'swap' ? 'receive' : tx.type,
              startTime: Date.now()
            }
            this.pendingTxs.set(tx.destinationTxHash, entry)
            alreadyMonitored.add(tx.destinationTxHash)
            added++
          }
        }
      } catch {
        // Skip keys whose IDB data is unavailable
      }
    }

    if (added > 0) {
      try {
        await this.saveToStorage()
      } finally {
        this.scheduleNextCheck()
      }
      console.log(TAG, `Restored ${added} transaction monitor(s)`)
    }
  }

  async addTransaction(
    tx: Omit<PendingZcashTx, 'startTime'>,
    options?: { checkImmediately?: boolean }
  ) {
    const accountScope = resolveAccountScope(tx, [])
    if (!accountScope) {
      throw new Error('Pending Zcash transaction requires a valid wallet and account identity')
    }
    if (!this.isCurrentNetworkTransaction(accountScope)) {
      throw new Error('Pending Zcash transaction does not match the active network')
    }
    const entry: PendingZcashTx = { ...tx, ...accountScope, startTime: Date.now() }
    this.pendingTxs.set(tx.txHash, entry)
    try {
      await this.saveToStorage()
    } finally {
      this.scheduleNextCheck()
    }
    console.log(TAG, 'Added tx for monitoring:', tx.txHash)

    if (options?.checkImmediately) {
      await this.checkTx(entry)
    }
  }

  async removeAccount(walletId: string, accountId?: string): Promise<void> {
    for (const [key, target] of this.receiveTargets) {
      if (
        target.walletId === walletId &&
        (!accountId || key === buildAccountKey(DEFAULT_NETWORK, walletId, accountId))
      )
        this.receiveTargets.delete(key)
    }
    await this.loadFromStorage()
    for (const [txHash, transaction] of this.pendingTxs) {
      if (
        transaction.walletId === walletId &&
        (accountId === undefined || transaction.accountId === accountId)
      ) {
        this.pendingTxs.delete(txHash)
      }
    }
    await this.saveToStorage()
    this.scheduleNextCheck()
  }

  async clear(): Promise<void> {
    this.pendingTxs.clear()
    this.receiveTargets.clear()
    await this.saveToStorage()
    this.scheduleNextCheck()
  }

  async handleAlarm() {
    await this.loadFromStorage()
    if (!this.hasCurrentNetworkTransactions()) {
      chrome.alarms.clear(ZCASH_TRANSACTION_MONITOR_ALARM)
      return
    }
    await this.runCheck()
    this.scheduleNextCheck()
  }

  async recheckNow() {
    await this.loadFromStorage()
    if (!this.hasCurrentNetworkTransactions()) return
    await this.runCheck()
  }

  private scheduleNextCheck() {
    if (!this.hasCurrentNetworkTransactions()) {
      chrome.alarms.clear(ZCASH_TRANSACTION_MONITOR_ALARM)
      return
    }
    chrome.alarms.create(ZCASH_TRANSACTION_MONITOR_ALARM, { delayInMinutes: POLL_DELAY_MIN })
  }

  private async runCheck() {
    const promises = Array.from(this.pendingTxs.values())
      .filter(tx => this.isCurrentNetworkTransaction(tx))
      .map(tx => this.checkTx(tx))
    await Promise.allSettled(promises)
  }

  private hasCurrentNetworkTransactions(): boolean {
    return Array.from(this.pendingTxs.values()).some(tx => this.isCurrentNetworkTransaction(tx))
  }

  private isCurrentNetworkTransaction(tx: AccountScope): boolean {
    return isAccountScopeForNetwork(tx, DEFAULT_NETWORK)
  }

  private async loadFromStorage() {
    try {
      await this.storageWrite
      await waitForHydration()
      const result = await chrome.storage.local.get(STORAGE_KEY)
      const stored = result[STORAGE_KEY]
      if (Array.isArray(stored)) {
        this.pendingTxs.clear()
        const wallets = useWalletStore.getState().wallets
        let migrated = false
        let hasUnresolvedRecords = false

        for (const value of stored) {
          if (!value || typeof value !== 'object') {
            hasUnresolvedRecords = true
            continue
          }
          const tx = value as Partial<PendingZcashTx>
          if (
            typeof tx.txHash !== 'string' ||
            typeof tx.transactionId !== 'string' ||
            typeof tx.startTime !== 'number'
          ) {
            hasUnresolvedRecords = true
            continue
          }

          const accountScope = resolveAccountScope(tx, wallets)
          if (!accountScope) {
            hasUnresolvedRecords = true
            console.warn(TAG, 'Skipped pending tx with unresolved account identity:', tx.txHash)
            continue
          }

          const normalized: PendingZcashTx = {
            ...tx,
            ...accountScope,
            txHash: tx.txHash,
            transactionId: tx.transactionId,
            startTime: tx.startTime
          }
          if (tx.walletId !== accountScope.walletId || tx.accountId !== accountScope.accountId) {
            migrated = true
          }
          this.pendingTxs.set(normalized.txHash, normalized)
        }

        if (migrated && !hasUnresolvedRecords) {
          await this.saveToStorage()
        }
      }
    } catch (error) {
      logger.error(`${TAG} Failed to load from storage`, undefined, undefined, error)
    }
  }

  private async saveToStorage() {
    const write = this.storageWrite.then(() =>
      chrome.storage.local.set({ [STORAGE_KEY]: Array.from(this.pendingTxs.values()) })
    )
    this.storageWrite = write.catch(() => {})
    await write
  }

  // ── Single tx check ──────────────────────────────────────────

  private async checkTx(tx: PendingZcashTx) {
    try {
      const records = await loadTransactions(tx.accountKey)
      const record = records.find(candidate => candidate.id === tx.transactionId)
      if (!record) return
      const rpc = getNetworkConfig(DEFAULT_NETWORK)
      const { getStatus } = getTrustedChainAdapter({
        family: 'zcash',
        capability: 'monitor'
      }).monitor
      if (record.status === 'failed') {
        const recordHash = record.txHash?.trim().toLowerCase()
        const recoverable =
          isRecoverableZcashFailure(record) &&
          (tx.type == null || record.type === tx.type) &&
          (!recordHash || recordHash === tx.txHash.trim().toLowerCase())
        const retryingExpiry =
          tx.notificationPending && record.failureReason === 'expired' && tx.type === 'send'
        if (recoverable && !retryingExpiry) {
          const lookup = await getStatus(rpc, tx.txHash)
          if (lookup.status === 'confirmed') {
            if (lookup.confirmations >= ZCASH_CONFIRMATIONS) {
              await this.finalizeTx(
                tx,
                'success',
                'confirmed',
                lookup.confirmations,
                undefined,
                true,
                { txHash: tx.txHash, confirmations: lookup.confirmations }
              )
            }
            return
          }
        }
        if (tx.notificationPending) {
          await this.finalizeTx(
            tx,
            'failed',
            record.failureReason ?? 'timeout',
            record.confirmations,
            undefined,
            true
          )
          return
        }
        await this.removePersistedTask(tx)
        return
      }
      if (
        record.status === 'success' &&
        (tx.notificationPending || !isIntentsSettledTransaction(tx.type))
      ) {
        await this.finalizeTx(tx, record.status, 'confirmed', record.confirmations, undefined, true)
        return
      }
      let lookup = await getStatus(rpc, tx.txHash)
      let expired = false
      const origin = record.txHash?.trim().toLowerCase() === tx.txHash.trim().toLowerCase()
      const expiryHeight = origin ? (record.expiryHeight ?? tx.expiryHeight) : undefined
      if (
        lookup.status === 'notfound' &&
        expiryHeight != null &&
        !record.confirmations &&
        record.status === 'pending'
      ) {
        const tip = await getBlockCount(rpc)
        expired = isExpiredAtTip(tip, expiryHeight, EXPIRY_BUFFER_BLOCKS)
        if (expired) {
          lookup = await getStatus(rpc, tx.txHash)
        }
      }

      const elapsedMs = Date.now() - tx.startTime
      const confirmedInDb = elapsedMs > TIMEOUT_MS ? await this.isAlreadyConfirmedInDB(tx) : false

      const action = decideMonitorSignal({
        lookup,
        minConfirmations: ZCASH_CONFIRMATIONS,
        expired,
        confirmedInDb
      })

      if (action === 'expire' && record.type === 'send') {
        tx = { ...tx, type: record.type, fromType: record.fromType, expiryHeight }
      }
      await this.applyMonitorAction(tx, action, lookup, rpc)
    } catch (error) {
      logger.error(`${TAG} Transaction status check failed`, undefined, undefined, error)
    }
  }

  private async applyMonitorAction(
    tx: PendingZcashTx,
    action: MonitorAction,
    lookup: TxLookup,
    rpc: ZcashConfirmationRpc
  ) {
    switch (action) {
      case 'confirm':
        console.info(TAG, 'Tx confirmed on-chain:', tx.txHash)
        const requiredScanHeight =
          tx.requiredScanHeight ??
          (lookup.status === 'confirmed' ? lookup.tip : undefined) ??
          (await getBlockCount(rpc)) ??
          undefined
        if (isIntentsSettledTransaction(tx.type)) {
          await this.finalizeIntentsOriginTx(
            tx,
            lookup.status === 'confirmed' ? lookup.confirmations : undefined,
            requiredScanHeight
          )
          return
        }
        await this.finalizeTx(
          tx,
          'success',
          'confirmed',
          lookup.status === 'confirmed' ? lookup.confirmations : undefined,
          requiredScanHeight
        )
        return
      case 'expire':
        console.warn(TAG, 'Tx expired past expiry height, marking failed:', tx.txHash)
        await this.finalizeTx(tx, 'failed', 'expired')
        return
      case 'clear':
        console.log(TAG, 'Tx already confirmed in DB, removing from monitor:', tx.txHash)
        await this.removePersistedTask(tx)
        return
      case 'wait':
        if (
          lookup.status === 'confirmed' &&
          lookup.confirmations > 0 &&
          !isIntentsSettledTransaction(tx.type)
        ) {
          await this.updateConfirmingStatus(tx, lookup.confirmations, lookup.blockHeight)
          await this.catchUpWallet(tx, lookup.confirmations)
        }
        return
    }
  }

  private async isAlreadyConfirmedInDB(tx: PendingZcashTx): Promise<boolean> {
    try {
      const txs = await loadTransactions(tx.accountKey)
      const record = txs.find(t => t.id === tx.transactionId)
      return record?.status === 'success'
    } catch {
      return false
    }
  }

  /**
   * Supply and swap are not complete when their Zcash deposit transaction is
   * confirmed. Keep the activity non-terminal until Intents reports SUCCESS,
   * FAILED, or REFUNDED.
   */
  private async finalizeIntentsOriginTx(
    tx: PendingZcashTx,
    confirmations?: number,
    requiredScanHeight?: number
  ) {
    if (this.finalizing.has(tx.txHash)) return
    this.finalizing.add(tx.txHash)
    try {
      const records = await loadTransactions(tx.accountKey)
      const record = records.find(candidate => candidate.id === tx.transactionId)
      if (!record) return
      if (!tx.settlementPending && record.status !== 'success' && record.status !== 'failed') {
        await transactionRecorder.updateTransaction(tx.accountKey, tx.transactionId, {
          status: 'pending',
          notified: false,
          ...(confirmations != null
            ? { confirmations, requiredConfirmations: ZCASH_CONFIRMATIONS }
            : {})
        })
      }
      if (await this.settleWallet(tx, requiredScanHeight)) await this.removePersistedTask(tx)
    } finally {
      this.finalizing.delete(tx.txHash)
    }
  }

  private async updateConfirmingStatus(
    tx: PendingZcashTx,
    confirmations: number,
    minedHeight?: number
  ) {
    const txs = await loadTransactions(tx.accountKey)
    const record: TransactionDetail | undefined = txs.find(t => t.id === tx.transactionId)
    if (!record || record.status === 'success' || record.status === 'failed') return
    if (
      record.status === 'confirming' ||
      record.status === 'relay_confirmed' ||
      record.status === 'pending'
    ) {
      const blockHeight =
        record.type === 'send' && isMinedZcashHeight(minedHeight) ? minedHeight : undefined
      if (
        record.status === 'confirming' &&
        (!blockHeight || blockHeight === record.blockHeight) &&
        record.confirmations === confirmations &&
        record.requiredConfirmations === ZCASH_CONFIRMATIONS
      ) {
        return
      }
      await transactionRecorder.updateTransaction(tx.accountKey, tx.transactionId, {
        status: 'confirming',
        ...(blockHeight && { blockHeight }),
        confirmations,
        requiredConfirmations: ZCASH_CONFIRMATIONS
      })
    }
  }

  private async catchUpWallet(tx: PendingZcashTx, confirmations: number): Promise<void> {
    if (
      tx.type !== 'send' &&
      tx.type !== 'receive' &&
      tx.type !== 'withdraw' &&
      tx.type !== 'claim'
    )
      return
    const threshold = getZcashDestinationCatchUpThreshold(confirmations)
    if (
      threshold <= (tx.destinationCatchUpConfirmations ?? 0) ||
      this.destinationCatchUpInFlight.has(tx.txHash)
    ) {
      return
    }
    this.destinationCatchUpInFlight.add(tx.txHash)
    try {
      if (!(await finalizeTxCatchUp(tx.accountKey))) return
      if (!this.pendingTxs.has(tx.txHash)) return
      const updated = { ...tx, destinationCatchUpConfirmations: threshold }
      this.pendingTxs.set(tx.txHash, updated)
      try {
        await this.saveToStorage()
      } catch (error) {
        this.pendingTxs.set(tx.txHash, tx)
        throw error
      }
    } finally {
      this.destinationCatchUpInFlight.delete(tx.txHash)
    }
  }

  private async settleWallet(tx: PendingZcashTx, requiredScanHeight?: number): Promise<boolean> {
    if (!tx.settlementPending || (tx.requiredScanHeight == null && requiredScanHeight != null)) {
      const updated = {
        ...tx,
        settlementPending: true,
        requiredScanHeight: tx.requiredScanHeight ?? requiredScanHeight
      }
      this.pendingTxs.set(tx.txHash, updated)
      try {
        await this.saveToStorage()
        tx = updated
      } catch (error) {
        if (this.pendingTxs.get(tx.txHash) === updated) this.pendingTxs.set(tx.txHash, tx)
        throw error
      }
    }

    const caughtUp = await finalizeTxCatchUp(tx.accountKey, tx.requiredScanHeight)
    const parsed = parseAccountKey(tx.accountKey)
    const scannedHeight = parsed
      ? backgroundZcashWalletRuntime.getWalletScannedHeight(parsed.walletId)
      : 0
    return isWalletSettlementComplete(caughtUp, scannedHeight, tx.requiredScanHeight)
  }

  // ── Finalize (success / failed) ──────────────────────────────

  private async finalizeTx(
    tx: PendingZcashTx,
    status: 'success' | 'failed',
    reason: 'confirmed' | 'expired' | 'timeout' = status === 'success' ? 'confirmed' : 'timeout',
    confirmations?: number,
    requiredScanHeight?: number,
    alreadyTerminal = false,
    confirmation?: ZcashConfirmation
  ) {
    if (this.finalizing.has(tx.txHash)) return
    this.finalizing.add(tx.txHash)
    try {
      if (status === 'success' && !tx.notificationPending && !alreadyTerminal) {
        if (confirmations != null) {
          await this.updateConfirmingStatus(tx, confirmations)
        }
        if (!(await this.settleWallet(tx, requiredScanHeight))) return
      }

      const { found, shouldNotify, statusMatches } = await this.updateIndexedDB(
        tx,
        status,
        reason,
        confirmations,
        confirmation
      )
      if (!found) return
      if (!statusMatches) {
        await this.removePersistedTask(tx)
        return
      }
      if (shouldNotify && !tx.notificationPending) {
        tx.notificationPending = true
        this.pendingTxs.set(tx.txHash, tx)
        await this.saveToStorage()
      }
      if (
        reason === 'expired' &&
        tx.type === 'send' &&
        tx.notificationPending &&
        tx.expiryHeight != null
      ) {
        const height = tx.expiryHeight + EXPIRY_BUFFER_BLOCKS
        const refreshed =
          tx.fromType === 'bonsai'
            ? await syncScheduler.settleExpiredBonsaiSend(tx.walletId, tx.accountId, height)
            : await finalizeTxCatchUp(tx.accountKey, height)
        if (!refreshed) return
      }
      let canNotify = false
      if (shouldNotify) {
        const notification = await transactionRecorder.markTerminalNotified(
          tx.accountKey,
          tx.transactionId,
          status
        )
        if (!notification.found) return
        canNotify = notification.newlyNotified
      }
      await deliverTerminalNotificationAndRemoveTask(
        !!tx.notificationPending && canNotify,
        () => this.notifyFrontend(tx, status, reason),
        () => this.removePersistedTask(tx)
      )
    } finally {
      this.finalizing.delete(tx.txHash)
    }
  }

  private async removePersistedTask(tx: PendingZcashTx): Promise<void> {
    this.pendingTxs.delete(tx.txHash)
    try {
      await this.saveToStorage()
    } catch (error) {
      this.pendingTxs.set(tx.txHash, tx)
      throw error
    }
  }

  private async updateIndexedDB(
    tx: PendingZcashTx,
    status: 'success' | 'failed',
    reason: 'confirmed' | 'expired' | 'timeout',
    confirmations?: number,
    confirmation?: ZcashConfirmation
  ): Promise<{ found: boolean; shouldNotify: boolean; statusMatches: boolean }> {
    return transactionRecorder.updateTerminalTransaction(
      tx.accountKey,
      tx.transactionId,
      {
        status,
        txHash: tx.txHash,
        ...(status === 'success' && confirmations != null
          ? { confirmations, requiredConfirmations: ZCASH_CONFIRMATIONS }
          : {}),
        ...(status === 'failed' && reason !== 'confirmed' ? { failureReason: reason } : {})
      },
      confirmation
    )
  }

  private notifyFrontend(
    tx: PendingZcashTx,
    status: 'success' | 'failed',
    reason: 'confirmed' | 'expired' | 'timeout'
  ) {
    const failureReason = status === 'failed' && reason !== 'confirmed' ? reason : undefined
    const message: TransactionStatusUpdatedMessage = {
      type: 'TRANSACTION_STATUS_UPDATED',
      accountKey: tx.accountKey,
      transactionId: tx.transactionId,
      status,
      ...(failureReason ? { failureReason } : {})
    }

    chrome.runtime.sendMessage(message).catch(() => {})
  }
}

export const zcashTxMonitor = new ZcashTxMonitor()
