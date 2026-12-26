import type { HardwareSignRequest } from '@/lib/hardware-tab'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { TimeoutError } from '@/lib/async-utils'
import { classifyError, getResponseErrorMessage } from '@/lib/errors'
import { MIN_SHIELDING_BALANCE_MESSAGE } from '@/core/zcash/shielding'
import {
  RPC_ENDPOINT_UNAVAILABLE_MESSAGE,
  WALLET_BUSY_MESSAGE,
  ZCASH_TRANSACTION_EXPIRED_MESSAGE
} from '@/core/zcash/wallet-rpc-errors'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { decodeZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import type { ZcashTxCompletedMessage } from '@/types/transaction-messages'

export function getZcashTransactionFailureMessage(error: unknown, code?: unknown): string {
  const message = error instanceof Error ? error.message : error
  if (
    message === MIN_SHIELDING_BALANCE_MESSAGE ||
    message === ZCASH_TRANSACTION_EXPIRED_MESSAGE ||
    message === WALLET_BUSY_MESSAGE ||
    message === RPC_ENDPOINT_UNAVAILABLE_MESSAGE
  ) {
    return message
  }
  return decodeZcashPreBroadcastError(code)?.message ?? classifyError(error).userMessage
}

export function waitForZcashTxCompleted(
  accountKey: string,
  transactionId: string,
  timeoutMs: number,
  dispatch: () => Promise<unknown>
): Promise<{ txHash: string }> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (result: { txHash: string } | Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.runtime.onMessage.removeListener(listener)
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    const listener = (
      message: Partial<ZcashTxCompletedMessage>,
      sender: chrome.runtime.MessageSender
    ) => {
      if (
        getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker' ||
        message.type !== 'ZCASH_TX_COMPLETED' ||
        message.accountKey !== accountKey ||
        message.transactionId !== transactionId
      )
        return

      if (message.error && message.completionPending) {
        finish(new TimeoutError(message.error))
      } else if (message.txHash) {
        finish({ txHash: message.txHash })
      } else if (message.error) {
        finish(decodeZcashPreBroadcastError(message.errorCode) ?? new Error(message.error))
      } else {
        finish(new Error('Transaction completed without tx hash'))
      }
    }
    const timer = setTimeout(() => finish(new TimeoutError('Transaction timed out')), timeoutMs)
    chrome.runtime.onMessage.addListener(listener)
    void Promise.resolve()
      .then(dispatch)
      .then(response => {
        if (
          !response ||
          typeof response !== 'object' ||
          !('success' in response) ||
          response.success !== true
        ) {
          finish(new Error(getResponseErrorMessage(response) ?? 'Failed to start transaction'))
        }
      })
      .catch(error =>
        finish(error instanceof Error ? error : new Error('Failed to start transaction'))
      )
  })
}

export async function trackHardwareBroadcast(
  request: HardwareSignRequest,
  accountKey: string,
  transactionId: string,
  hash: string,
  sentAmount: string
): Promise<void> {
  if (
    request.quoteBinding?.provider === 'rhea-cross-chain-dex' &&
    request.quoteBinding.quoteHandle
  ) {
    try {
      await rheaSwapClient.recordTransactionSubmission(request.quoteBinding.quoteHandle, hash)
      await rheaSwapClient.startMonitoring({
        quoteHandle: request.quoteBinding.quoteHandle,
        accountKey,
        walletId: request.walletId,
        accountId: request.accountId,
        transactionId,
        isCrossChain: request.quoteBinding.isCrossChain === true,
        destinationAsset: request.quoteBinding.destinationAsset,
        destinationChain: request.quoteBinding.destinationChain
      })
      await rheaSwapClient.reportSubmission(request.quoteBinding.quoteHandle)
    } catch (error) {
      console.warn(
        '[RHEA Swap] Hardware transaction was broadcast but reporting failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
    }
  }

  try {
    const updateResponse = await chrome.runtime.sendMessage({
      type: 'UPDATE_TRANSACTION',
      accountKey,
      transactionId,
      updates: {
        txHash: hash,
        status: 'pending',
        notified: false,
        ...(request.monitorParams?.depositAddress
          ? { depositAddress: request.monitorParams.depositAddress }
          : {})
      }
    })
    if (!updateResponse?.success) {
      throw new Error(
        getResponseErrorMessage(updateResponse) || 'Failed to update transaction record'
      )
    }
  } catch {
    console.error('[HardwareSign] Broadcast record update failed')
  }

  try {
    if (request.kind === 'swap' && request.monitorParams) {
      await chrome.runtime.sendMessage({
        type: 'START_TRANSACTION_MONITOR',
        swap: {
          ...request.monitorParams,
          amountIn: sentAmount,
          accountKey,
          walletId: request.walletId,
          accountId: request.accountId,
          transactionId
        }
      })
    } else {
      await chrome.runtime.sendMessage({
        type: 'START_ZCASH_TX_MONITOR',
        tx: {
          txHash: hash,
          accountKey,
          walletId: request.walletId,
          accountId: request.accountId,
          transactionId,
          amount: sentAmount,
          type: request.kind
        }
      })
    }
  } catch {
    console.error('[HardwareSign] Broadcast monitor registration failed')
  }

  try {
    zcashWalletRuntimeClient.requestSync()
  } catch {
    console.error('[HardwareSign] Post-broadcast sync request failed')
  }
}
