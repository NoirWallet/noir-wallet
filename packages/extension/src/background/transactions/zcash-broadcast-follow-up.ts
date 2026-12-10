import { isIntentsSettledTransaction } from '@/core/transactions/domain/cross-chain-settlement'
import type { NativeZecNearIntentsSwapReview } from '@/services/clients/near-intents/native-zec-swap'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { withTimeout } from '@/lib/async-utils'
import { safeBig } from '@/lib/big'
import { logger } from '@/lib/logger'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import type { QuoteBinding } from '@/types'
import { RHEA_SWAP_TRANSACTION_MONITOR_ALARM } from '@/services/swap/providers/rhea/background/transaction-monitor'
import { transactionMonitor } from './transaction-monitor'
import { transactionRecorder } from './transaction-recorder'
import type { BackgroundZcashTransaction } from './zcash-transaction-execution'
import { computeExpiryHeight, zcashTxMonitor } from './zcash-tx-monitor'

export async function recordAndMonitorZcashBroadcast(
  transaction: BackgroundZcashTransaction,
  broadcast: {
    txid: string
    txHashes: string[]
    onChainAmount?: string
    nativeIntentsQuote?: NativeZecNearIntentsSwapReview | null
    quoteProvider?: QuoteBinding['provider']
  },
  getLatestBlock: ZcashWalletCore['getLatestBlock'],
  rheaMonitoringEnabled: boolean
): Promise<void> {
  const { action, walletId, accountId, accountKey, transactionId, txType, monitorParams } =
    transaction
  const { txid, txHashes, onChainAmount, nativeIntentsQuote, quoteProvider } = broadcast
  const actionLabel = action === 'shield' ? 'Shield' : 'Send'
  const expiryHeight = await computeExpiryHeight(() =>
    withTimeout(getLatestBlock(), 3_000, 'Transaction expiry height')
  )
  const isCrossChain = isIntentsSettledTransaction(txType)
  const isOnChainTx = action === 'send' || action === 'shield' || txType === 'supply'

  // Once a txid exists the tx is broadcast and irreversible; no bookkeeping
  // error below may downgrade it to "failed". The tx stays pending and its
  // monitor (or a later sync) finalizes it.
  try {
    if (action === 'shield' && onChainAmount) {
      await transactionRecorder.updateTransaction(accountKey, transactionId, {
        amount: onChainAmount
      })
    }
    await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'broadcast',
      id: transactionId,
      hash: txid,
      hashes: txHashes,
      expiryHeight
    })
  } catch {
    logger.warn(`${actionLabel} post-broadcast record update deferred`, walletId, accountId)
  }

  try {
    if (isOnChainTx) {
      await zcashTxMonitor.addTransaction({
        txHash: txid,
        accountKey,
        walletId,
        accountId,
        transactionId,
        amount: onChainAmount,
        type: isCrossChain ? txType : (txType ?? action),
        expiryHeight
      })
    }
  } catch {
    logger.warn(`${actionLabel} post-broadcast monitoring deferred`, walletId, accountId)
  }

  try {
    const effectiveMonitorParams = nativeIntentsQuote
      ? {
          depositAddress: nativeIntentsQuote.depositAddress,
          tokenInSymbol: 'ZEC',
          tokenOutSymbol: formatSwapReceiveSymbol({
            symbol: nativeIntentsQuote.destinationSymbol,
            blockchain: nativeIntentsQuote.destinationBlockchain,
            assetId:
              nativeIntentsQuote.destination.protocolAssetId ||
              nativeIntentsQuote.destination.assetId
          }),
          amountIn: nativeIntentsQuote.amountZec,
          amountOut: safeBig(nativeIntentsQuote.expectedOutputRaw)
            .div(safeBig(10).pow(nativeIntentsQuote.destinationDecimals))
            .toString(),
          actionName: 'Swap',
          originChain: 'zcash',
          destinationChain: nativeIntentsQuote.destinationBlockchain
        }
      : monitorParams
    if (isCrossChain && effectiveMonitorParams) {
      await transactionMonitor.addTransaction({
        depositAddress: effectiveMonitorParams.depositAddress,
        tokenInSymbol: effectiveMonitorParams.tokenInSymbol,
        tokenOutSymbol: effectiveMonitorParams.tokenOutSymbol,
        amountIn: effectiveMonitorParams.amountIn,
        amountOut: effectiveMonitorParams.amountOut,
        actionName: effectiveMonitorParams.actionName,
        accountKey,
        walletId,
        accountId,
        transactionId,
        originChain: effectiveMonitorParams.originChain,
        destinationChain: effectiveMonitorParams.destinationChain
      })
    }
  } catch {
    logger.warn(`${actionLabel} post-broadcast relay monitoring deferred`, walletId, accountId)
  }

  if (txType === 'swap' && rheaMonitoringEnabled && quoteProvider === 'rhea-cross-chain-dex') {
    void chrome.alarms
      .create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
      .catch(() => {})
  }
}
