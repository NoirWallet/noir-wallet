import { buildAccountKey } from '@/core/wallet/account-scope'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import type { Transaction } from '@/types/wallet'
import { WALLET_CONFIG } from '@/config/wallet'
import { getResponseErrorMessage } from '@/lib/errors'
import { sanitizeMemoForRecipient } from '@/lib/zcash-memo'
import {
  getZcashTransactionFailureMessage,
  waitForZcashTxCompleted
} from '@/services/chains/zcash/zcash-transaction-completion'
import { TimeoutError } from '@/lib/async-utils'
import { TRANSACTION_PENDING_MESSAGE } from '@/core/transactions/transaction-status-copy'
import { isValidAddTransactionResponse } from '@/lib/transaction-record-response'
import { isZcashPreBroadcastError, ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'
import type {
  SendTransactionParams,
  TransactionResult
} from '@/services/chains/zcash/zcash-transaction-types'
import type { Network } from '@/types'

export type ZcashSendOutcome = TransactionResult | { step: 'sync-required'; accountKey: string }

export function getZcashAccountChangedMessage({
  replacesTransactionId
}: Pick<SendTransactionParams, 'replacesTransactionId'>): string {
  return replacesTransactionId
    ? 'Account changed. Reopen Speed Up.'
    : 'Account changed. Review again.'
}

interface WalletSelection {
  readonly currentNetwork: Network
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
}

export function getActiveAccountKey({
  currentNetwork,
  currentWalletId,
  currentAccountId
}: WalletSelection): string | null {
  return currentWalletId && currentAccountId
    ? buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
    : null
}

export function buildZcashTransaction(
  params: SendTransactionParams,
  scope: WalletSelection & {
    readSelection: () => WalletSelection
    refreshSelection: () => Promise<void>
  }
) {
  return Object.freeze({
    ...scope,
    params: Object.freeze({ ...params, txType: params.txType ?? 'send', memo: params.memo ?? '' }),
    onChainMemo: sanitizeMemoForRecipient(params.to, params.memo)
  })
}

export async function sendZcashTransaction({
  params,
  readSelection,
  refreshSelection,
  onChainMemo,
  ...selection
}: ReturnType<typeof buildZcashTransaction>): Promise<ZcashSendOutcome> {
  const {
    to,
    amount,
    from,
    fromType,
    txType,
    memo,
    fee,
    marginalFeeZats,
    feeQuoteId,
    feeTier,
    nu8,
    replacesTransactionId,
    expectedAccountKey,
    displayTo,
    quoteBinding,
    monitorParams,
    onCreated
  } = params
  const accountChangedMessage = getZcashAccountChangedMessage(params)

  if (expectedAccountKey) {
    if (getActiveAccountKey(readSelection()) !== expectedAccountKey) {
      return { step: 'failed', error: accountChangedMessage }
    }
    try {
      await refreshSelection()
    } catch {
      return { step: 'failed', error: 'Unable to verify the active account. Please try again.' }
    }
  }
  const {
    currentNetwork: capturedNetwork,
    currentWalletId: capturedWalletId,
    currentAccountId: capturedAccountId
  } = expectedAccountKey ? readSelection() : selection
  if (!capturedWalletId || !capturedAccountId) {
    return { step: 'failed', error: 'No active account selected' }
  }

  const accountKey = buildAccountKey(capturedNetwork, capturedWalletId, capturedAccountId)
  if (expectedAccountKey && accountKey !== expectedAccountKey) {
    return { step: 'failed', error: accountChangedMessage }
  }
  let tx: Transaction | undefined
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'ADD_TRANSACTION',
      accountKey,
      transaction: {
        txHash: '',
        status: 'pending',
        type: txType,
        amount,
        to: displayTo || to,
        from,
        fromType,
        memo,
        fee,
        timestamp: Date.now(),
        network: capturedNetwork,
        notified: false,
        ...(replacesTransactionId ? { replacesTransactionId } : {}),
        ...(quoteBinding ? { quoteBinding } : {}),
        ...(nu8 ? { nu8 } : {}),
        ...(nu8 && quoteBinding?.provider === 'rhea-cross-chain-dex'
          ? { depositAddress: to }
          : monitorParams?.depositAddress
            ? { depositAddress: monitorParams.depositAddress }
            : {})
      }
    })

    if (!isValidAddTransactionResponse(response)) {
      throw new Error(getResponseErrorMessage(response) ?? 'Failed to add transaction')
    }

    const recordedTx = response.transaction
    tx = recordedTx
    if (expectedAccountKey) {
      if (getActiveAccountKey(readSelection()) !== expectedAccountKey) {
        throw new Error(accountChangedMessage)
      }
      await refreshSelection()
      if (getActiveAccountKey(readSelection()) !== expectedAccountKey) {
        throw new Error(accountChangedMessage)
      }
    }
    onCreated?.(recordedTx, accountKey)

    const completion = waitForZcashTxCompleted(
      accountKey,
      recordedTx.id,
      WALLET_CONFIG.SYNC.RPC_TIMEOUT_MS.TRANSACTION,
      () =>
        chrome.runtime.sendMessage({
          type: 'BACKGROUND_ZCASH_TX',
          action: 'send',
          walletId: capturedWalletId,
          accountId: capturedAccountId,
          accountKey,
          transactionId: recordedTx.id,
          txType,
          sendParams: nu8
            ? { to, amount, fundingSource: fromType }
            : { to, amount, memo: onChainMemo, fundingSource: fromType },
          ...(nu8 ? { nu8 } : {}),
          marginalFeeZats,
          feeQuoteId,
          feeTier,
          monitorParams:
            !nu8 && monitorParams
              ? {
                  depositAddress: monitorParams.depositAddress,
                  tokenInSymbol: monitorParams.tokenInSymbol,
                  tokenOutSymbol: monitorParams.tokenOutSymbol,
                  amountIn: amount,
                  amountOut: monitorParams.amountOut,
                  actionName: monitorParams.actionName,
                  originChain: monitorParams.originChain,
                  destinationChain: monitorParams.destinationChain
                }
              : undefined
        })
    )
    const { txHash } = await completion

    try {
      zcashWalletRuntimeClient.requestSync()
    } catch {
      // A later scheduled sync can still reconcile the broadcast.
    }

    return {
      step: 'success',
      txHash,
      transactionId: tx.id,
      accountKey,
      timestamp: tx.timestamp
    }
  } catch (err) {
    const persisted = tx
      ? await import('@/store/account-data-store')
          .then(async ({ useAccountDataStore }) => {
            await useAccountDataStore.getState().reloadTransactions(accountKey)
            return useAccountDataStore
              .getState()
              .getTransactions(accountKey)
              .find(record => record.id === tx?.id)
          })
          .catch(() => undefined)
      : undefined
    if (
      tx &&
      persisted?.txHash &&
      (!persisted.submissionUnknown ||
        persisted.status === 'success' ||
        persisted.status === 'relay_confirmed')
    ) {
      return {
        step: 'success',
        txHash: persisted.txHash,
        transactionId: tx.id,
        accountKey,
        timestamp: tx.timestamp
      }
    }
    if (
      tx &&
      persisted?.status !== 'failed' &&
      (err instanceof TimeoutError ||
        (persisted?.submissionUnknown &&
          (persisted.status === 'pending' || persisted.status === 'confirming')))
    ) {
      return {
        step: 'pending',
        error: TRANSACTION_PENDING_MESSAGE,
        transactionId: tx.id,
        accountKey,
        timestamp: tx.timestamp
      }
    }
    if (isZcashPreBroadcastError(err)) {
      if (err.code === ZCASH_SYNC_REQUIRED) {
        return { step: 'sync-required', accountKey }
      }
      return { step: 'failed', error: err.message, failureCode: err.code, accountKey }
    }
    console.error('Transaction failed:', err)
    const errorMessage =
      expectedAccountKey && err instanceof Error && err.message === accountChangedMessage
        ? err.message
        : getZcashTransactionFailureMessage(err)

    if (tx)
      await chrome.runtime
        .sendMessage({
          type: 'UPDATE_TRANSACTION',
          accountKey,
          transactionId: tx.id,
          updates: {
            status: 'failed',
            notified: true
          }
        })
        .catch(() => {})

    return { step: 'failed', error: errorMessage, transactionId: tx?.id, accountKey }
  }
}
