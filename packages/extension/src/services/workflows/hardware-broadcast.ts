import type { HardwareSignRequest } from '@/lib/hardware-tab'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { getResponseErrorMessage } from '@/lib/errors'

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
