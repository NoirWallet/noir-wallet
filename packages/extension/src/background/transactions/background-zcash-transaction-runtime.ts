import { dappHandler } from '@/background/dapp/dapp-handler'
import type { HardwarePcztPendingReview } from '@/background/hardware/pczt-flow'
import { ZEC_DECIMALS } from '@/config/wallet'
import { loadTransactions } from '@/lib/indexed-db'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { assertActiveBackgroundAccountScope } from '@/background/wallet/zcash-account-operations'
import { parseTrustedExtensionRuntimeMessage } from '@/lib/runtime-message-security'
import { isZcashOperationAnalyticsContext } from '@/lib/analytics/operations'
import { handleBackgroundZcashTx } from './zcash-transaction-execution'

interface Dependencies {
  readonly prepareWalletCoreForTx: (
    walletId?: string,
    accountId?: string,
    siteBound?: boolean
  ) => Promise<import('@/core/zcash/wallet-core').ZcashWalletCore>
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export function createBackgroundZcashTransactionRuntime(deps: Dependencies) {
  async function assertHardwareDAppBinding(request: HardwareSignRequest): Promise<void> {
    if (deps.walletSessionLifecycle.isLockCleanupPending) throw new Error('Wallet is locked')
    if (
      request.kind !== 'send' ||
      !request.origin ||
      !request.dappRequestId ||
      request.authorizationRevision === undefined
    ) {
      throw new Error('Invalid dApp hardware signing request.')
    }
    if (
      !(await dappHandler.isAuthorizedZcashAccountCurrent(
        request.origin,
        request.walletId,
        request.accountId,
        request.authorizationRevision
      ))
    ) {
      throw new Error('This site is no longer authorized. Review the request again.')
    }
  }

  async function ensurePendingHardwareTransactionRecord(
    accountKey: string,
    transactionId: string,
    review: HardwarePcztPendingReview
  ): Promise<void> {
    const transaction = (await loadTransactions(accountKey)).find(
      record => record.id === transactionId
    )
    if (
      !transaction ||
      transaction.status !== 'pending' ||
      transaction.txHash ||
      transaction.backgroundSendStarted ||
      transaction.chainHashes?.length ||
      transaction.destinationTxHash
    ) {
      throw new Error('Transaction record is unavailable or already submitted')
    }
    if (
      transaction.network !== review.network ||
      transaction.type !== review.kind ||
      transaction.timestamp < review.reviewedAt ||
      transaction.amount !== review.amount ||
      transaction.to !== review.to ||
      transaction.fee !== formatBaseUnitDecimalAmount(review.feeZats, ZEC_DECIMALS) ||
      transaction.fromType !== review.fundingSource ||
      (transaction.memo ?? '') !== review.memo ||
      JSON.stringify(transaction.quoteBinding) !== JSON.stringify(review.quoteBinding)
    ) {
      throw new Error('Pending transaction does not match the hardware signing review')
    }
  }

  function createAccountRuntime() {
    const zcashTransactionAccountRuntime = {
      assertActiveAccount: assertActiveBackgroundAccountScope,
      prepareAccount: deps.prepareWalletCoreForTx
    }
    return zcashTransactionAccountRuntime
  }

  async function recordUncertainBroadcast(
    accountKey: string,
    transactionId: string,
    txHash: string,
    txHashes: string[] = [txHash]
  ): Promise<void> {
    await writeLocalActivity('legacy-zcash', accountKey, {
      kind: 'broadcast',
      id: transactionId,
      hash: txHash,
      hashes: txHashes
    })
  }

  async function executeShield(
    params: Readonly<Record<string, unknown>>,
    runtime: Omit<
      Parameters<typeof handleBackgroundZcashTx>[1],
      'assertActiveAccount' | 'prepareAccount' | 'recordUncertainBroadcast'
    >
  ): Promise<void> {
    const message = parseTrustedExtensionRuntimeMessage({ ...params, type: 'BACKGROUND_ZCASH_TX' })
    const {
      action,
      walletId,
      accountId,
      accountKey,
      transactionId,
      marginalFeeZats,
      feeQuoteId,
      analytics
    } = message
    if (
      action !== 'shield' ||
      typeof walletId !== 'string' ||
      typeof accountId !== 'string' ||
      typeof accountKey !== 'string' ||
      typeof transactionId !== 'string'
    ) {
      throw new Error('Invalid Shield transaction')
    }
    await handleBackgroundZcashTx(
      {
        action,
        walletId,
        accountId,
        accountKey,
        transactionId,
        ...(typeof marginalFeeZats === 'number' ? { marginalFeeZats } : {}),
        ...(typeof feeQuoteId === 'string' ? { feeQuoteId } : {}),
        ...(isZcashOperationAnalyticsContext(analytics) ? { analytics } : {})
      },
      { ...runtime, ...createAccountRuntime(), recordUncertainBroadcast }
    )
  }

  return {
    assertHardwareDAppBinding,
    ensurePendingHardwareTransactionRecord,
    recordUncertainBroadcast,
    createAccountRuntime,
    executeShield
  }
}
