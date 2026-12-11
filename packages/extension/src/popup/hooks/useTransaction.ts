import { request } from '@/lib/runtime-request'
import { runtimeReplyRecord } from '@/background/runtime/response'
import { useState, useCallback, useRef } from 'react'
import { buildAccountKey } from '@/store/account-data-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import type { AddressType, TransactionType, Transaction, QuoteBinding } from '@/types/wallet'
import type { ZcashOperationAnalyticsContext } from '@/lib/analytics/operations'
import { WALLET_CONFIG } from '@/config/wallet'
import type { FeeTier } from '@/config/fee'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { sanitizeMemoForRecipient } from '@/lib/zcash-memo'
import { waitForZcashTxCompleted } from '@/popup/services/zcash-transaction-completion'
import { TimeoutError } from '@/lib/async-utils'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { isValidAddTransactionResponse } from '@/lib/transaction-record-response'
import { useAccountDataStore } from '@/store/account-data-store'
import { isZcashPreBroadcastError, type ZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import { getZcashChainId } from '@/core/chains/registry'
import type { ShieldOperationKind } from '@/services/shield'
import {
  confirmShield,
  prepareZcashShield,
  type PreparedZcashShield
} from '@/services/shield/client'

export type TransactionStep = 'idle' | 'pending' | 'submitted' | 'confirming' | 'success' | 'failed'

export type TxAnalyticsSpec = ZcashOperationAnalyticsContext

export interface SendTransactionParams {
  to: string
  amount: string
  from: string
  fromType: AddressType
  txType?: TransactionType
  memo?: string
  fee?: string
  /** ZIP-317 marginal fee per action (zatoshis); omitted = standard tier. */
  marginalFeeZats?: number
  feeQuoteId?: string
  feeTier?: FeeTier
  /** Expired transaction being retried by this send. */
  replacesTransactionId?: string
  /** Require this exact account to remain active until the send is dispatched. */
  expectedAccountKey?: string
  displayTo?: string
  quoteBinding?: QuoteBinding
  monitorParams?: {
    depositAddress: string
    tokenInSymbol: string
    tokenOutSymbol: string
    amountOut: string
    actionName: string
    originChain?: string
    destinationChain?: string
  }
  /** Context for the background-owned operation outcome event. */
  analytics?: TxAnalyticsSpec
  onCreated?: (transaction: Transaction, accountKey: string) => void
  /** Route a shielded Zcash action through the Shield service. */
  viaShield?: Readonly<{ kind: ShieldOperationKind }>
}

export interface TransactionResult {
  step: 'success' | 'pending' | 'failed'
  txHash?: string
  transactionId?: string
  accountKey?: string
  error?: string
  failureCode?: ZcashPreBroadcastError['code']
  timestamp?: number
}

export interface UseTransactionReturn {
  step: TransactionStep
  txHash: string
  error: string | null
  currentTx: Transaction | null
  sendTransaction: (params: SendTransactionParams) => Promise<TransactionResult>
  reset: () => void
}

function getActiveAccountKey(): string | null {
  const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
  return currentWalletId && currentAccountId
    ? buildAccountKey(currentNetwork, currentWalletId, currentAccountId)
    : null
}

/**
 * Hook for managing transaction lifecycle: create -> send -> update status
 */
export function useTransaction(): UseTransactionReturn {
  const [step, setStep] = useState<TransactionStep>('idle')
  const [txHash, setTxHash] = useState('')
  const [error, setError] = useState<string | null>(null)
  const currentTxRef = useRef<Transaction | null>(null)

  const network = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)

  const sendTransaction = useCallback(
    async (params: SendTransactionParams): Promise<TransactionResult> => {
      const {
        to,
        amount,
        from,
        fromType: _fromType,
        txType = 'send',
        memo: _memo,
        fee: explicitFee,
        marginalFeeZats,
        feeQuoteId,
        feeTier,
        replacesTransactionId,
        expectedAccountKey,
        displayTo,
        quoteBinding,
        monitorParams,
        analytics,
        onCreated,
        viaShield
      } = params
      const accountChangedMessage = replacesTransactionId
        ? 'Account changed. Reopen Speed Up.'
        : 'Account changed. Review again.'
      const fromType: AddressType = _fromType
      const memo = _memo ?? ''
      const onChainMemo = sanitizeMemoForRecipient(to, _memo)

      const fee = explicitFee ?? WALLET_CONFIG.NETWORK_FEE

      setStep('pending')
      setError(null)

      if (expectedAccountKey) {
        if (getActiveAccountKey() !== expectedAccountKey) {
          setError(accountChangedMessage)
          setStep('failed')
          return { step: 'failed', error: accountChangedMessage }
        }
        try {
          await rehydrateWalletStore()
        } catch {
          const errorMessage = 'Unable to verify the active account. Please try again.'
          setError(errorMessage)
          setStep('failed')
          return { step: 'failed', error: errorMessage }
        }
      }
      const activeAtStart = expectedAccountKey ? useWalletStore.getState() : null
      const capturedNetwork = activeAtStart?.currentNetwork ?? network
      const capturedWalletId = activeAtStart?.currentWalletId ?? currentWalletId
      const capturedAccountId = activeAtStart?.currentAccountId ?? currentAccountId
      if (!capturedWalletId || !capturedAccountId) {
        const errorMessage = 'No active account selected'
        setError(errorMessage)
        setStep('failed')
        return { step: 'failed', error: errorMessage }
      }

      const accountKey = buildAccountKey(capturedNetwork, capturedWalletId, capturedAccountId)
      if (expectedAccountKey && accountKey !== expectedAccountKey) {
        setError(accountChangedMessage)
        setStep('failed')
        return { step: 'failed', error: accountChangedMessage }
      }
      let tx: Transaction | undefined
      let hash: string | undefined
      try {
        const preparedShield = viaShield
          ? await prepareZcashShield({
              network: capturedNetwork,
              walletId: capturedWalletId,
              accountId: capturedAccountId,
              intent: {
                kind: viaShield.kind,
                provider: 'zcash-shield',
                scope: {
                  network: capturedNetwork,
                  walletId: capturedWalletId,
                  accountId: capturedAccountId
                },
                source: {
                  chainId: getZcashChainId(capturedNetwork),
                  assetId: `${getZcashChainId(capturedNetwork)}/slip44:133`
                },
                amount:
                  viaShield.kind === 'shield'
                    ? { kind: 'all-shieldable' }
                    : { kind: 'exact', raw: amount },
                ...(viaShield.kind === 'send' || viaShield.kind === 'unshield'
                  ? { recipient: to, ...(memo ? { memo: onChainMemo } : {}) }
                  : {})
              },
              execution: {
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
                  ...(monitorParams?.depositAddress
                    ? { depositAddress: monitorParams.depositAddress }
                    : {})
                },
                execute: {
                  action: 'send',
                  walletId: capturedWalletId,
                  accountId: capturedAccountId,
                  accountKey,
                  txType,
                  sendParams: { to, amount, memo: onChainMemo, fundingSource: fromType },
                  marginalFeeZats,
                  feeQuoteId,
                  feeTier,
                  monitorParams: monitorParams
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
                    : undefined,
                  analytics
                }
              }
            })
          : (runtimeReplyRecord(
              await request({
                type: 'activity/record',
                action: 'add',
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
                  ...(monitorParams?.depositAddress
                    ? { depositAddress: monitorParams.depositAddress }
                    : {})
                }
              })
            ) as { success: true; transaction: Transaction })

        if (!viaShield && !isValidAddTransactionResponse(preparedShield)) {
          throw new Error(getResponseErrorMessage(preparedShield) ?? 'Failed to add transaction')
        }

        const recordedTx = viaShield
          ? preparedShield.transaction
          : isValidAddTransactionResponse(preparedShield)
            ? preparedShield.transaction
            : undefined
        if (!recordedTx?.id) throw new Error('Failed to add transaction')
        tx = recordedTx
        if (expectedAccountKey) {
          if (getActiveAccountKey() !== expectedAccountKey) {
            throw new Error(accountChangedMessage)
          }
          await rehydrateWalletStore()
          if (getActiveAccountKey() !== expectedAccountKey) {
            throw new Error(accountChangedMessage)
          }
        }
        currentTxRef.current = recordedTx
        onCreated?.(recordedTx, accountKey)

        const completion = waitForZcashTxCompleted(
          accountKey,
          recordedTx.id,
          WALLET_CONFIG.SYNC.RPC_TIMEOUT_MS.TRANSACTION,
          () =>
            viaShield
              ? confirmShield({
                  provider: 'zcash-shield',
                  reviewId: (preparedShield as PreparedZcashShield).reviewId,
                  payloadFingerprint: (preparedShield as PreparedZcashShield).payloadFingerprint
                })
              : request({
                  type: 'network/sync',
                  action: 'tx',
                  operation: 'send',
                  walletId: capturedWalletId,
                  accountId: capturedAccountId,
                  accountKey,
                  transactionId: recordedTx.id,
                  txType,
                  sendParams: { to, amount, memo: onChainMemo, fundingSource: fromType },
                  marginalFeeZats,
                  feeQuoteId,
                  feeTier,
                  monitorParams: monitorParams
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
                    : undefined,
                  analytics
                })
        )
        hash = (await completion).txHash

        try {
          zcashWalletRuntimeClient.requestSync()
        } catch {
          // A later scheduled sync can still reconcile the broadcast.
        }

        setTxHash(hash)
        setStep('submitted')
        return {
          step: 'success',
          txHash: hash,
          transactionId: recordedTx.id,
          accountKey,
          timestamp: recordedTx.timestamp
        }
      } catch (err) {
        if (hash && tx) {
          setTxHash(hash)
          setStep('submitted')
          return {
            step: 'success',
            txHash: hash,
            transactionId: tx.id,
            accountKey,
            timestamp: tx.timestamp
          }
        }
        const persisted = tx
          ? await useAccountDataStore
              .getState()
              .reloadTransactions(accountKey)
              .then(() =>
                useAccountDataStore
                  .getState()
                  .getTransactions(accountKey)
                  .find(record => record.id === tx?.id)
              )
              .catch(() => undefined)
          : undefined
        if (persisted?.txHash && tx) {
          setTxHash(persisted.txHash)
          setStep('submitted')
          return {
            step: 'success',
            txHash: persisted.txHash,
            transactionId: tx.id,
            accountKey,
            timestamp: tx.timestamp
          }
        }
        if (err instanceof TimeoutError && tx) {
          setError(TRANSACTION_PENDING_MESSAGE)
          setStep('pending')
          return {
            step: 'pending',
            error: TRANSACTION_PENDING_MESSAGE,
            transactionId: tx.id,
            accountKey,
            timestamp: tx.timestamp
          }
        }
        if (isZcashPreBroadcastError(err)) {
          currentTxRef.current = null
          setError(err.message)
          setStep('failed')
          return { step: 'failed', error: err.message, failureCode: err.code, accountKey }
        }
        console.error('Transaction failed:', err)
        const errorMessage =
          expectedAccountKey && err instanceof Error && err.message === accountChangedMessage
            ? err.message
            : classifyError(err).userMessage

        if (tx)
          await chrome.runtime
            .sendMessage({
              type: 'activity/record',
              action: 'update',
              accountKey,
              transactionId: tx.id,
              updates: {
                status: 'failed',
                notified: true
              }
            })
            .catch(() => {})

        setError(errorMessage)
        setStep('failed')
        return { step: 'failed', error: errorMessage, transactionId: tx?.id, accountKey }
      }
    },
    [network, currentWalletId, currentAccountId]
  )

  const reset = useCallback(() => {
    setStep('idle')
    setTxHash('')
    setError(null)
    currentTxRef.current = null
  }, [])

  return {
    step,
    txHash,
    error,
    currentTx: currentTxRef.current,
    sendTransaction,
    reset
  }
}
