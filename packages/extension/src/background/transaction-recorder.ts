import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import type { Nu8PaymentReview, Transaction } from '@/types'
import type { ZcashTxCompletedMessage } from '@/types/transaction-messages'
import type { BackgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { loadTransactions } from '@/lib/indexed-db'
import type { ZcashConfirmation } from '@/lib/transaction-status'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import type { AccountScope } from '@/core/wallet/account-scope'
import { isZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import { getRetryableWalletRpcUserMessage } from '@/core/zcash/wallet-rpc-errors'

type PaymentAuthorization = Awaited<ReturnType<BackgroundZcashWalletRuntime['authorizeNu8Payment']>>

export interface AddTransactionRequest {
  accountKey: string
  transaction: Omit<Transaction, 'id'>
}

type CompletionResult = Omit<ZcashTxCompletedMessage, 'type' | 'accountKey' | 'transactionId'>

export class TransactionRecorder {
  private readonly completionListeners = new Map<string, (result: CompletionResult) => void>()

  /** Hears how a background send ended, as its page would; returns the way to stop listening. */
  observeCompletion(
    accountKey: string,
    transactionId: string,
    listener: (result: CompletionResult) => void
  ): () => void {
    const key = JSON.stringify([accountKey, transactionId])
    this.completionListeners.set(key, listener)
    return () => {
      if (this.completionListeners.get(key) === listener) this.completionListeners.delete(key)
    }
  }

  async requirePendingTransaction(
    accountKey: string,
    transactionId: string,
    review?: Nu8PaymentReview
  ) {
    const record = (await loadTransactions(accountKey)).find(tx => tx.id === transactionId)
    if (!record || record.status !== 'pending' || record.txHash) {
      throw new Error('Transaction record is unavailable or already submitted')
    }
    if (Boolean(record.nu8) !== Boolean(review)) {
      throw new Error('NU8 payment review does not match the transaction record.')
    }
    return record
  }

  async claimBackgroundSend({
    accountKey,
    transactionId,
    review,
    authorize
  }: {
    accountKey: string
    transactionId: string
    review?: Nu8PaymentReview
    authorize: (record: Transaction) => Promise<PaymentAuthorization>
  }): Promise<
    ({ record: Transaction } & Partial<Omit<PaymentAuthorization, 'binding'>>) | undefined
  > {
    const record = await this.requirePendingTransaction(accountKey, transactionId, review)
    if (review && record.backgroundSendStarted) {
      this.publishPendingCompletion(accountKey, transactionId)
      return
    }
    const payment = review && (await authorize(record))
    const claim = await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'begin-background-send',
      id: transactionId,
      nu8: payment?.binding
    })
    if (!claim.changed) {
      if (review) this.publishPendingCompletion(accountKey, transactionId)
      return
    }
    return {
      record,
      execution: payment?.execution,
      submissionDeadline: payment?.submissionDeadline
    }
  }

  publishCompletion(accountKey: string, transactionId: string, result: CompletionResult): void {
    this.completionListeners.get(JSON.stringify([accountKey, transactionId]))?.(result)
    void chrome.runtime
      .sendMessage({ type: 'ZCASH_TX_COMPLETED', accountKey, transactionId, ...result })
      .catch(() => {})
  }

  publishPendingCompletion(accountKey: string, transactionId: string): void {
    this.publishCompletion(accountKey, transactionId, {
      error: TRANSACTION_PENDING_MESSAGE,
      completionPending: true
    })
  }

  async replayBackgroundCompletion(accountKey: string, transactionId: string): Promise<boolean> {
    const record = (await loadTransactions(accountKey)).find(tx => tx.id === transactionId)
    if (!record?.txHash) return false
    this.publishBackgroundCompletion(accountKey, record)
    return true
  }

  async recordUncertainSend(
    scope: AccountScope,
    transactionId: string,
    result: { txId: string; txIds?: string[] },
    review?: Nu8PaymentReview
  ): Promise<void> {
    const { accountKey, walletId } = scope
    const { txId, txIds = [txId] } = result
    if (review) {
      const uncertainIndex = txIds.indexOf(txId)
      await writeLocalActivity('legacy-zcash', accountKey, {
        kind: 'worker-broadcast',
        context: { accountKey, transactionId },
        walletId,
        result: {
          txHash: txId,
          txHashes: uncertainIndex < 0 ? [txId] : txIds.slice(0, uncertainIndex + 1),
          submissionUnknown: true
        }
      })
      return
    }
    await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'broadcast',
      id: transactionId,
      hash: txId,
      hashes: txIds
    })
  }

  publishBackgroundCompletion(accountKey: string, record: Transaction): void {
    if (
      record.submissionUnknown &&
      (record.status === 'pending' || record.status === 'confirming')
    ) {
      this.publishPendingCompletion(accountKey, record.id)
      return
    }
    this.publishCompletion(
      accountKey,
      record.id,
      record.submissionUnknown && record.status === 'failed'
        ? { error: 'Transaction submission could not be confirmed.' }
        : { txHash: record.txHash }
    )
  }

  reportUnclaimedReviewFailure(input: {
    accountKey: string
    transactionId: string
    review?: Nu8PaymentReview
    backgroundSendStarted: boolean
    error: unknown
  }): boolean {
    const { accountKey, transactionId, review, backgroundSendStarted, error } = input
    if (!review || backgroundSendStarted) return false
    const message = error instanceof Error ? error.message : 'NU8 payment is unavailable.'
    this.publishCompletion(accountKey, transactionId, {
      error: getRetryableWalletRpcUserMessage(message),
      ...(isZcashPreBroadcastError(error) ? { errorCode: error.code } : {})
    })
    return true
  }

  async addTransaction(req: AddTransactionRequest): Promise<Transaction> {
    const { accountKey, transaction } = req

    const id = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const newTx: Transaction = { ...transaction, id }

    await writeLocalActivity('legacy-zcash', accountKey, { kind: 'add', transaction: newTx })

    this.broadcastTransactionAdded(accountKey)

    return newTx
  }

  async updateTransaction(
    accountKey: string,
    transactionId: string,
    updates: Partial<Transaction>,
    options: { onlyIfUnsubmitted?: boolean } = {}
  ): Promise<void> {
    const result = await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'update',
      id: transactionId,
      updates,
      onlyIfUnsubmitted: options.onlyIfUnsubmitted
    })
    if (result.changed) this.broadcastTransactionUpdated(accountKey, transactionId)
  }

  async discardUnsubmittedSend(accountKey: string, transactionId: string): Promise<boolean> {
    const result = await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'discard-unsubmitted-send',
      id: transactionId
    })
    if (result.changed) this.broadcastTransactionUpdated(accountKey, transactionId)
    return !result.transactions.some(transaction => transaction.id === transactionId)
  }

  async updateTerminalTransaction(
    accountKey: string,
    transactionId: string,
    updates: Partial<Transaction> & { status: 'success' | 'failed' },
    confirmation?: ZcashConfirmation
  ): Promise<{ found: boolean; shouldNotify: boolean; statusMatches: boolean }> {
    const result = await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'terminal',
      id: transactionId,
      updates,
      confirmation
    })
    const previous = result.previous.find(transaction => transaction.id === transactionId)
    const transaction = result.transactions.find(transaction => transaction.id === transactionId)
    const found = Boolean(previous)
    const statusMatches = transaction?.status === updates.status
    const shouldNotify =
      statusMatches && (!transaction.notified || previous?.status !== transaction.status)
    if (result.changed) this.broadcastTransactionUpdated(accountKey, transactionId)
    return { found, shouldNotify, statusMatches }
  }

  async markTerminalNotified(
    accountKey: string,
    transactionId: string,
    status: 'success' | 'failed'
  ): Promise<{ found: boolean; newlyNotified: boolean }> {
    const result = await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'notified',
      id: transactionId,
      status
    })
    const previous = result.previous.find(transaction => transaction.id === transactionId)
    return { found: Boolean(previous), newlyNotified: result.changed }
  }

  private broadcastTransactionAdded(accountKey: string) {
    void chrome.runtime
      .sendMessage({
        type: 'TRANSACTION_ADDED',
        accountKey
      })
      .catch(() => {})
  }

  private broadcastTransactionUpdated(accountKey: string, transactionId: string) {
    void chrome.runtime
      .sendMessage({
        type: 'TRANSACTION_UPDATED',
        accountKey,
        transactionId
      })
      .catch(() => {})
  }
}

export const transactionRecorder = new TransactionRecorder()
