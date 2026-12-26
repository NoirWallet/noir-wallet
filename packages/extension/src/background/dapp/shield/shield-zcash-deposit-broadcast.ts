import { ZEC_DECIMALS } from '@/config/wallet'
import {
  assertShieldZcashDepositDeadline,
  bindShieldZcashDepositFee,
  shieldZcashDepositPaymentBinding,
  type ExternalShieldDeposit,
  type ExternalShieldDepositScope,
  type ReviewedShieldZcashDeposit
} from '@/core/services/confidential-funding/confidential-external-deposit'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import {
  isTransactionSubmissionUnknown,
  requireSuccessfulTransfer,
  ZcashFeeQuoteExpiredError
} from '@/core/zcash/transfer-result'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { zcashSubmissionFailure } from '@/core/zcash/wallet-rpc-errors'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { loadTransactions } from '@/lib/indexed-db'
import { logger } from '@/lib/logger'
import { buildAccountKey } from '@/store/account-data-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '../../account/account-context-transition'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { withTxSyncPause } from '../../sync/sync-scheduler'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import { catchUpAfterOnChainTx } from '../../transactions/tx-sync'
import { computeExpiryHeight, zcashTxMonitor } from '../../chains/zcash/zcash-tx-monitor'
import { TimeoutError, withTimeout } from '@/lib/async-utils'

async function requirePayer(
  input: ExternalShieldDepositScope & { readonly refundAddress: string }
) {
  await rehydrateWalletStore()
  const walletState = useWalletStore.getState()
  if (
    walletState.currentNetwork !== input.network ||
    backgroundZcashWalletRuntime.getNetwork() !== input.network ||
    walletState.currentWalletId !== input.keyDomainId ||
    walletState.currentAccountId !== input.accountId
  ) {
    throw new Error('Active Wallet Account changed')
  }
  const wallet = walletState.getWallet(input.keyDomainId)
  const account = walletState.getAccount(input.keyDomainId, input.accountId)
  if (!wallet || !account) throw new Error('Wallet account no longer available')
  if (isZcashHardwareKeySource(wallet.keySource)) {
    throw new Error('Transparent ZEC funding is not available for this hardware wallet.')
  }
  const fromAddress = account.addresses.transparent
  if (!fromAddress || fromAddress !== input.refundAddress) {
    throw new Error('Shield quote refund address is invalid.')
  }
  return account.derivationIndex
}

export async function quoteShieldZcashDeposit(
  input: ExternalShieldDeposit
): Promise<ReviewedShieldZcashDeposit> {
  const amount = formatBaseUnitDecimalAmount(input.amountRaw, ZEC_DECIMALS)
  return accountContextTransition.runActiveOperationWhenReady(
    whenReady => withTxSyncPause(input.keyDomainId, whenReady),
    async () => {
      assertShieldZcashDepositDeadline(input.expiresAt)
      const accountIndex = await requirePayer(input)
      const walletCore = await backgroundZcashWalletRuntime.getWalletCore(
        input.keyDomainId,
        input.accountId
      )
      await prepareTransparentSpend(walletCore, amount, accountIndex)
      const quotePaymentFee = async () => {
        assertShieldZcashDepositDeadline(input.expiresAt)
        const feeQuote = await walletCore.getFeeQuote()
        const marginalFeeZats = marginalFeeForTier('standard', feeQuote.standardMarginalFeeZats)
        const estimate = await walletCore.estimateTransferFee(
          input.depositAddress,
          amount,
          undefined,
          marginalFeeZats,
          'transparent',
          undefined,
          feeQuote.id
        )
        const fee = bindShieldZcashDepositFee({
          expiresAt: input.expiresAt,
          feeQuote,
          estimate,
          marginalFeeZats
        })
        if ((await requirePayer(input)) !== accountIndex)
          throw new Error('Active Wallet Account changed')
        assertShieldZcashDepositDeadline(fee.submissionDeadline)
        return fee
      }
      const fee = await quotePaymentFee().catch(error => {
        if (!(error instanceof ZcashFeeQuoteExpiredError)) throw error
        return quotePaymentFee()
      })
      return Object.freeze({
        ...shieldZcashDepositPaymentBinding(input),
        accountIndex,
        ...fee
      })
    }
  )
}

export async function broadcastShieldZcashDeposit(
  input: ReviewedShieldZcashDeposit,
  verifySite: () => Promise<void>
): Promise<{ txHash: string }> {
  async function requireApprovedPayer() {
    if ((await requirePayer(input)) !== input.accountIndex)
      throw new Error('Active Wallet Account changed')
    await verifySite()
    assertShieldZcashDepositDeadline(input.submissionDeadline)
  }
  await requireApprovedPayer()
  const amount = formatBaseUnitDecimalAmount(input.amountRaw, ZEC_DECIMALS)
  const fee = formatBaseUnitDecimalAmount(input.feeZats, ZEC_DECIMALS)
  const accountKey = buildAccountKey(input.network, input.keyDomainId, input.accountId)
  let transactionId: string | undefined
  let broadcastHash: string | undefined
  return accountContextTransition
    .runActiveOperationWhenReady(
      whenReady => withTxSyncPause(input.keyDomainId, whenReady),
      async () => {
        await requireApprovedPayer()
        const recorded = await loadTransactions(accountKey)
        const previousPayments = recorded.filter(
          tx =>
            tx.type === 'send' &&
            tx.fromType === 'transparent' &&
            tx.to === input.depositAddress &&
            tx.depositAddress === input.depositAddress &&
            tx.from === input.refundAddress &&
            tx.amount === amount
        )
        const alreadyBroadcast = previousPayments.find(
          tx => /^[0-9a-fA-F]{64}$/.test(tx.txHash) && tx.status !== 'failed'
        )
        if (alreadyBroadcast) return { txHash: alreadyBroadcast.txHash }
        if (previousPayments.some(tx => tx.status !== 'failed' || tx.txHash)) {
          throw new Error('ZEC deposit payment is already being submitted')
        }
        const walletCore = await backgroundZcashWalletRuntime.getWalletCore(
          input.keyDomainId,
          input.accountId
        )
        const tx = await transactionRecorder.addTransaction({
          accountKey,
          transaction: {
            txHash: '',
            status: 'pending',
            type: 'send',
            amount,
            to: input.depositAddress,
            from: input.refundAddress,
            fromType: 'transparent',
            memo: '',
            fee,
            timestamp: Date.now(),
            network: input.network,
            notified: false,
            depositAddress: input.depositAddress
          }
        })
        transactionId = tx.id
        await requireApprovedPayer()
        let unknownSubmission: Error | undefined
        try {
          const transferResult = await walletCore.sendTransaction(
            {
              to: input.depositAddress,
              amount,
              fundingSource: 'transparent',
              marginalFeeZats: input.marginalFeeZats,
              feeQuoteId: input.feeQuoteId
            },
            input.feeZats,
            input.submissionDeadline,
            input.accountIndex,
            { accountKey, transactionId: tx.id },
            true
          )
          broadcastHash = requireSuccessfulTransfer(transferResult).txHash
        } catch (error) {
          if (!isTransactionSubmissionUnknown(error)) throw error
          broadcastHash = error.txId
          unknownSubmission = error
        }
        const expiryHeight = await computeExpiryHeight(() =>
          withTimeout(walletCore.getLatestBlock(), 3_000, 'Transaction expiry height')
        ).catch(() => undefined)
        await transactionRecorder
          .updateTransaction(accountKey, tx.id, {
            txHash: broadcastHash,
            ...(unknownSubmission && { submissionUnknown: true }),
            ...(expiryHeight !== undefined ? { expiryHeight } : {})
          })
          .catch(() => undefined)
        await zcashTxMonitor
          .addTransaction({
            txHash: broadcastHash,
            accountKey,
            walletId: input.keyDomainId,
            accountId: input.accountId,
            transactionId: tx.id,
            amount,
            type: 'send',
            ...(expiryHeight !== undefined ? { expiryHeight } : {})
          })
          .catch(() => undefined)
        void catchUpAfterOnChainTx(input.keyDomainId, input.accountId).catch(error => {
          logger.warn('Shield ZEC deposit catch-up failed', input.keyDomainId, input.accountId)
          console.error('[ShieldZcashDeposit] catchUpAfterOnChainTx failed:', error)
          backgroundZcashWalletRuntime.requestSync()
        })
        if (unknownSubmission) throw unknownSubmission
        return { txHash: broadcastHash }
      }
    )
    .catch(async error => {
      if (!broadcastHash && transactionId && !(error instanceof TimeoutError)) {
        await transactionRecorder
          .updateTransaction(accountKey, transactionId, zcashSubmissionFailure(error), {
            onlyIfUnsubmitted: true
          })
          .catch(() => undefined)
      }
      throw error instanceof Error ? error : new Error('ZEC deposit payment failed')
    })
}
