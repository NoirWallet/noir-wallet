import { request } from '@/lib/runtime-request'
import { trackEvent } from '@/background/platform/analytics/reporter'
import type { NativeZecNearIntentsSwapReview } from '@/services/clients/near-intents/native-zec-swap'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import {
  isTransactionSubmissionUnknown,
  isZcashPreBroadcastError,
  requireSuccessfulTransfer
} from '@/core/zcash/transfer-result'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'
import { getRetryableWalletRpcUserMessage } from '@/core/zcash/wallet-rpc-errors'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import {
  projectZcashOperationEvent,
  resolveZcashAnalyticsOperation,
  zcashOperationCollector,
  type ZcashAnalyticsOperation,
  type ZcashOperationAnalyticsContext
} from '@/lib/analytics/operations'
import { TimeoutError } from '@/lib/async-utils'
import { loadTransactions } from '@/lib/indexed-db'
import { logger } from '@/lib/logger'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { useWalletStore } from '@/store/wallet-store'
import type { SendTransactionParams, TransactionType } from '@/types'
import type {
  TransactionStatusUpdatedMessage,
  ZcashTxCompletedMessage
} from '@/types/transaction-messages'
import type { ConfidentialFundingCoordinator } from '@/services/shield/dispatch'
import {
  markNativeZecNearIntentsSwapTerminal,
  readRheaZcashTransferDeadline
} from '@/services/swap/dispatch'
import { refreshAfterOnChainBroadcast } from './tx-sync'
import { transactionRecorder } from '../../activity/transaction-recorder'
import { recordAndMonitorZcashBroadcast } from './zcash-broadcast-follow-up'

export interface ZcashTransactionAccountRuntime {
  assertActiveAccount(walletId: string, accountId: string, accountKey?: string): Promise<void>
  prepareAccount(walletId: string, accountId: string, siteBound?: boolean): Promise<ZcashWalletCore>
}

interface ZcashTransactionRuntime extends ZcashTransactionAccountRuntime {
  withAccountOperation<T>(walletId: string, operation: () => Promise<T>): Promise<T>
  getConfidentialFundingCoordinator(): Pick<
    ConfidentialFundingCoordinator,
    'getNativeZecNearIntentsSwap' | 'claimNativeZecNearIntentsSpend'
  > | null
  rheaMonitoringEnabled: boolean
  recordUncertainBroadcast(
    accountKey: string,
    transactionId: string,
    txHash: string,
    txHashes?: string[]
  ): Promise<void>
}

export interface BackgroundZcashTransaction {
  action: 'send' | 'shield'
  walletId: string
  accountId: string
  accountKey: string
  transactionId: string
  txType?: TransactionType
  sendParams?: SendTransactionParams
  marginalFeeZats?: number
  feeQuoteId?: string
  monitorParams?: {
    depositAddress: string
    tokenInSymbol: string
    tokenOutSymbol: string
    amountIn: string
    amountOut: string
    actionName: string
    originChain?: string
    destinationChain?: string
  }
  analytics?: ZcashOperationAnalyticsContext
}

const activeBackgroundZcashSends = new Set<string>()

/**
 * Handle Zcash on-chain transaction in background
 * Supports shield and shielded-pool sends, including Unshield transfers.
 * Executes WASM call and updates transaction status,
 * so the operation completes even if popup is closed.
 */
export async function handleBackgroundZcashTx(
  params: BackgroundZcashTransaction,
  runtime: ZcashTransactionRuntime
): Promise<void> {
  const {
    action,
    walletId,
    accountId,
    accountKey,
    transactionId,
    txType,
    sendParams,
    marginalFeeZats,
    feeQuoteId,
    analytics
  } = params
  const actionLabel = action === 'shield' ? 'Shield' : 'Send'
  const sendKey = action === 'send' ? JSON.stringify([accountKey, transactionId]) : undefined
  if (sendKey && activeBackgroundZcashSends.has(sendKey)) return
  if (sendKey) activeBackgroundZcashSends.add(sendKey)
  let onChainAmount = sendParams?.amount
  let broadcastTxHash: string | undefined
  let backgroundSendStarted = false
  let claimedNativeQuoteBinding: NativeZecNearIntentsSwapReview['quoteBinding'] | undefined
  let analyticsOperation: ZcashAnalyticsOperation | null = null
  logger.info(`Starting ${actionLabel} operation`, walletId, accountId)

  try {
    await runtime.assertActiveAccount(walletId, accountId, accountKey)
    await runtime.withAccountOperation(walletId, async () => {
      await runtime.assertActiveAccount(walletId, accountId, accountKey)
      const approvedAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!approvedAccount) throw new Error('Approved Zcash account is unavailable')
      const approvedAccountIndex = approvedAccount.derivationIndex
      const pendingRecord = (await loadTransactions(accountKey)).find(tx => tx.id === transactionId)
      if (!pendingRecord || pendingRecord.status !== 'pending' || pendingRecord.txHash) {
        throw new Error('Transaction record is unavailable or already submitted')
      }
      if (action === 'send') {
        const claim = await writeLocalActivity('legacy-zcash', accountKey, {
          kind: 'begin-background-send',
          id: transactionId
        })
        if (!claim.changed) return
        backgroundSendStarted = true
      }
      analyticsOperation = resolveZcashAnalyticsOperation(
        action === 'shield' ? 'shield' : pendingRecord.type === 'swap' ? 'swap' : 'send',
        pendingRecord.quoteBinding?.userAction
      )
      const walletCore = await runtime.prepareAccount(walletId, accountId)
      if (action === 'shield') {
        if (!walletId || !accountId) {
          throw new Error('No account available. Please select an account and try again.')
        }
        const transparentBalance = getShieldableTransparentBalance(
          await prepareTransparentSpend(walletCore)
        )
        if (!hasEnoughTransparentBalanceToShield(transparentBalance)) {
          throw new Error(MIN_SHIELDING_BALANCE_MESSAGE)
        }
        onChainAmount = transparentBalance
        await transactionRecorder.updateTransaction(accountKey, transactionId, {
          amount: transparentBalance
        })
      }

      const transparentSend = action === 'send' && sendParams?.fundingSource === 'transparent'
      const ordinaryTransparentSend =
        transparentSend && pendingRecord.type === 'send' && !pendingRecord.quoteBinding
      if (transparentSend && !ordinaryTransparentSend) {
        await prepareTransparentSpend(walletCore, sendParams.amount)
      }

      let nativeIntentsQuote: NativeZecNearIntentsSwapReview | null | undefined
      let txid: string
      let txHashes: string[]
      const transactionContext = { accountKey, transactionId }
      if (action === 'shield') {
        const shieldResult = await walletCore.shieldFunds(
          marginalFeeZats,
          approvedAccountIndex,
          transactionContext,
          feeQuoteId
        )
        txid = shieldResult.txid
        txHashes = [txid]
        broadcastTxHash = txid
        if (shieldResult.amount) {
          onChainAmount = shieldResult.amount
        }
      } else {
        const confidentialFundingCoordinator = runtime.getConfidentialFundingCoordinator()
        nativeIntentsQuote =
          pendingRecord.quoteBinding?.provider === 'near-intents'
            ? await confidentialFundingCoordinator?.getNativeZecNearIntentsSwap(
                pendingRecord.quoteBinding.quoteHandle ?? ''
              )
            : null
        if (
          pendingRecord.quoteBinding?.provider === 'near-intents' &&
          (!nativeIntentsQuote || txType !== 'swap' || !confidentialFundingCoordinator)
        ) {
          throw new Error('Native ZEC Intents quote is unavailable')
        }
        const submissionDeadline = nativeIntentsQuote
          ? await confidentialFundingCoordinator!.claimNativeZecNearIntentsSpend({
              walletId,
              accountId,
              transactionId,
              binding: pendingRecord.quoteBinding!,
              to: sendParams!.to,
              amount: sendParams!.amount,
              fundingSource: sendParams!.fundingSource ?? 'shielded'
            })
          : await readRheaZcashTransferDeadline(
              pendingRecord.quoteBinding,
              sendParams!.to,
              sendParams!.amount,
              sendParams!.fundingSource
            )
        if (nativeIntentsQuote) {
          claimedNativeQuoteBinding = nativeIntentsQuote.quoteBinding
          await transactionRecorder.updateTransaction(accountKey, transactionId, {
            depositAddress: nativeIntentsQuote.depositAddress
          })
        }
        const transferResult = await walletCore.sendTransaction(
          { ...sendParams!, marginalFeeZats, feeQuoteId },
          submissionDeadline,
          approvedAccountIndex,
          transactionContext,
          ordinaryTransparentSend ? {} : undefined
        )
        const successfulTransfer = requireSuccessfulTransfer(transferResult)
        txid = successfulTransfer.txHash
        txHashes = successfulTransfer.txHashes
        broadcastTxHash = txid
      }
      logger.info(`${actionLabel} broadcast completed`, walletId, accountId)

      await recordAndMonitorZcashBroadcast(
        params,
        {
          txid,
          txHashes,
          onChainAmount,
          nativeIntentsQuote,
          quoteProvider: pendingRecord.quoteBinding?.provider
        },
        () => walletCore.getLatestBlock(),
        runtime.rheaMonitoringEnabled
      )

      if (analytics && analyticsOperation) {
        const event = projectZcashOperationEvent(
          analyticsOperation,
          'broadcast',
          analytics,
          `zcash:${accountKey}:${transactionId}:broadcast`,
          zcashOperationCollector(
            analyticsOperation,
            sendParams?.fundingSource ?? analytics.fundingSource,
            onChainAmount,
            sendParams?.to
          )
        )
        trackEvent(event.name, event.options)
      }

      chrome.runtime
        .sendMessage({
          type: 'activity/completed',
          chain: 'zcash',
          accountKey,
          transactionId,
          txHash: txid
        })
        .catch(() => {})

      const statusMessage: TransactionStatusUpdatedMessage = {
        type: 'activity/status',
        accountKey,
        transactionId,
        status: 'pending'
      }
      request(statusMessage).catch(() => {})
    })

    if (walletId && accountId && (action === 'shield' || backgroundSendStarted)) {
      void refreshAfterOnChainBroadcast(walletId).catch(error => {
        logger.warn('Post-send balance refresh failed', walletId, accountId)
        console.error('[Background] refreshAfterOnChainBroadcast failed:', error)
      })
    }
  } catch (error) {
    await recoverZcashTransaction(
      params,
      { broadcastTxHash, backgroundSendStarted, claimedNativeQuoteBinding, analyticsOperation },
      error,
      runtime.recordUncertainBroadcast
    )
  } finally {
    if (sendKey) activeBackgroundZcashSends.delete(sendKey)
  }
}

async function recoverZcashTransaction(
  params: BackgroundZcashTransaction,
  progress: {
    broadcastTxHash: string | undefined
    backgroundSendStarted: boolean
    claimedNativeQuoteBinding: NativeZecNearIntentsSwapReview['quoteBinding'] | undefined
    analyticsOperation: ZcashAnalyticsOperation | null
  },
  error: unknown,
  recordUncertainBroadcast: ZcashTransactionRuntime['recordUncertainBroadcast']
): Promise<void> {
  const { action, walletId, accountId, accountKey, transactionId, analytics } = params
  const { backgroundSendStarted, claimedNativeQuoteBinding, analyticsOperation } = progress
  const actionLabel = action === 'shield' ? 'Shield' : 'Send'
  if (isTransactionSubmissionUnknown(error)) {
    await recordUncertainBroadcast(accountKey, transactionId, error.txId, error.txIds).catch(() =>
      logger.error(`${actionLabel} uncertain broadcast could not be recorded`, walletId, accountId)
    )
    chrome.runtime
      .sendMessage({
        type: 'activity/completed',
        chain: 'zcash',
        accountKey,
        transactionId,
        error: TRANSACTION_PENDING_MESSAGE,
        completionPending: true
      })
      .catch(() => {})
    return
  }
  let broadcastTxHash = progress.broadcastTxHash
  if (!broadcastTxHash) {
    const recorded = await loadTransactions(accountKey)
      .then(records => records.find(record => record.id === transactionId))
      .catch(() => undefined)
    broadcastTxHash = recorded?.txHash || undefined
  }
  if (broadcastTxHash) {
    chrome.runtime
      .sendMessage({
        type: 'activity/completed',
        chain: 'zcash',
        accountKey,
        transactionId,
        txHash: broadcastTxHash
      })
      .catch(() => {})
    return
  }
  const rejectedBeforeBroadcast = backgroundSendStarted && isZcashPreBroadcastError(error)
  if (rejectedBeforeBroadcast) {
    const discarded = await transactionRecorder
      .discardUnsubmittedSend(accountKey, transactionId)
      .catch(() => false)
    if (discarded) {
      if (claimedNativeQuoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS') {
        await markNativeZecNearIntentsSwapTerminal(
          claimedNativeQuoteBinding,
          transactionId,
          'FAILED'
        ).catch(() => {
          logger.warn(
            'Failed to finalize unsubmitted native ZEC Intents quote',
            walletId,
            accountId
          )
        })
      }
      const completion: ZcashTxCompletedMessage = {
        type: 'activity/completed',
        chain: 'zcash',
        accountKey,
        transactionId,
        error: error.message,
        errorCode: error.code
      }
      void request(completion).catch(() => {})
      return
    }
  }
  if (error instanceof TimeoutError || rejectedBeforeBroadcast) {
    chrome.runtime
      .sendMessage({
        type: 'activity/completed',
        chain: 'zcash',
        accountKey,
        transactionId,
        error: TRANSACTION_PENDING_MESSAGE,
        completionPending: true
      })
      .catch(() => {})
    return
  }
  logger.error(`${actionLabel} failed:`, walletId, accountId)

  const rawMessage =
    error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message || `${actionLabel} failed`
      : `${actionLabel} failed`
  const userMessage = getRetryableWalletRpcUserMessage(rawMessage)

  if (analytics && analyticsOperation) {
    const event = projectZcashOperationEvent(
      analyticsOperation,
      'failed',
      analytics,
      `zcash:${accountKey}:${transactionId}:failed`
    )
    trackEvent(event.name, event.options)
  }

  try {
    const txs = await loadTransactions(accountKey)
    const tx = txs.find(t => t.id === transactionId)
    if (tx) {
      await transactionRecorder.updateTransaction(
        accountKey,
        transactionId,
        { status: 'failed', notified: true },
        { onlyIfUnsubmitted: action === 'send' && !backgroundSendStarted }
      )
    }
  } catch {
    logger.error(`Failed to update ${actionLabel} transaction status:`, walletId, accountId)
  }

  chrome.runtime
    .sendMessage({
      type: 'activity/completed',
      chain: 'zcash',
      accountKey,
      transactionId,
      error: userMessage
    })
    .catch(() => {})
}
