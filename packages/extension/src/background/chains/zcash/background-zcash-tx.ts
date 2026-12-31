import { backgroundState } from '../../bootstrap/runtime-state'
import { getTrustedChainAdapter } from '../index'
import { backgroundServices } from '../../bootstrap/services'
import { restoreBackgroundZcashRuntimeFromSession } from '../../dapp/dapp-entry'
import { dappHandler } from '../../dapp/dapp-handler'
import {
  assertActiveBackgroundAccountScope,
  createZcashRecoveryScope,
  withZcashAccountOperation
} from '../../account/account-operations'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { credentialSession } from '../../wallet/credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { buildAccountKey, type AccountScope } from '@/core/wallet/account-scope'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { prepareTransparentSpend } from '@/core/wallet/transparent-spend-preflight'
import { readHardwareSignRequest, type HardwareSignRequest } from '@/lib/hardware-tab'
import { loadTransactions } from '@/lib/indexed-db'
import { writeLocalActivity } from '@/infrastructure/persistence/repositories/local-activity'
import { buildHardwarePczt, type PcztBuildInput } from '@/infrastructure/keyring/hardware-pczt'
import { signingAdapter } from '../../hardware/registry'
import {
  getRetryableWalletRpcUserMessage,
  zcashSubmissionFailure
} from '@/core/zcash/wallet-rpc-errors'
import { withTxSyncPause, syncScheduler } from '../../sync/sync-scheduler'
import { createTaskZcashFundingPort, type TaskZcashAccount } from '../../task/task-zcash-funding'
import { getWorkerClient } from '@/infrastructure/worker/client'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import {
  readNativeZecIntentsSwapStatus,
  markNativeZecIntentsSwapTerminal
} from '../../swap/native-zec-intents-swap'
import type { ConfidentialFundingCoordinator } from '../../confidential/confidential-funding-coordinator'
import type { SendTransactionParams, TransactionType } from '@/types'
import type { Nu8PaymentReview } from '@/types/wallet'
import {
  isNativeZecIntentsSwapBinding,
  readNearIntentsZcashDepositDeadline,
  type NativeZecIntentsSwapReview
} from '@/core/transactions/native-zec-intents-swap'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import { logger } from '@/lib/logger'
import { transactionMonitor } from '../../transactions/transaction-monitor'
import { zcashTxMonitor, computeExpiryHeight } from './zcash-tx-monitor'
import { TimeoutError, withTimeout } from '@/lib/async-utils'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { safeBig } from '@/lib/big'
import { isIntentsSettledTransaction } from '@/core/transactions/cross-chain-transaction'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { refreshAfterOnChainBroadcast } from '../../transactions/tx-sync'
import {
  isTransactionSubmissionUnknown,
  isZcashPreBroadcastError,
  requireSuccessfulTransfer,
  ZcashSyncRequiredError
} from '@/core/zcash/transfer-result'
import { assertRheaSwapSubmissionDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import { readRheaZcashTransferDeadline } from '../../swap/rhea/rhea-swap'
import type { TransactionStatusUpdatedMessage } from '@/types/transaction-messages'
import { RHEA_SWAP_TRANSACTION_MONITOR_ALARM } from '../../swap/rhea/rhea-swap-transaction-monitor'

/**
 * Rehydrate state, unlock from the session if needed, restore the account into
 * the wallet core and return it ready for a transaction.
 */
export async function prepareWalletCoreForTx(
  walletId?: string,
  accountId?: string,
  siteBound = false
) {
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  const targetWalletId = walletId || state.currentWalletId
  const targetAccountId = accountId || state.currentAccountId
  if (!targetWalletId) throw new Error('Wallet not initialized')
  if (!targetAccountId) throw new Error('Account not found')
  const selectedAccount = state.getAccount(targetWalletId, targetAccountId)
  if (
    !selectedAccount ||
    !isAccountNetworkEnabled(selectedAccount, state.currentNetwork, 'zcash')
  ) {
    throw new Error('Zcash is not enabled for this account')
  }
  if (siteBound) {
    await backgroundZcashWalletRuntime.prepareDAppAccount(targetWalletId, targetAccountId)
    return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId)
  }
  await credentialLifecycle.assertActiveAccountSupportsChain(
    targetWalletId,
    targetAccountId,
    'zcash'
  )
  await backgroundZcashWalletRuntime.initialize()

  if (!(await credentialSession.hasUnlockSession())) {
    if (!backgroundZcashWalletRuntime.isLocked()) await backgroundZcashWalletRuntime.lock()
    throw new Error('Wallet locked and no attested credential session is available')
  }
  const targetWallet = state.getWallet(targetWalletId)
  if (!targetWallet) throw new Error('Wallet not found')

  if (backgroundZcashWalletRuntime.getSessionPassword() === null) {
    if (
      !isZcashHardwareKeySource(targetWallet.keySource) &&
      !(await credentialSession.bindZcashCredential(targetWalletId))
    ) {
      await backgroundZcashWalletRuntime.lock().catch(() => {})
      throw new Error('Wallet locked and no attested credential session is available')
    }
    if (
      !(await backgroundZcashWalletRuntime.restoreFromCredentialSession(
        targetWalletId,
        targetAccountId || undefined
      ))
    ) {
      throw new Error('Wallet credential session could not restore the selected account')
    }
  } else if (
    backgroundZcashWalletRuntime.isLocked() &&
    !(await restoreBackgroundZcashRuntimeFromSession())
  ) {
    throw new Error('Wallet locked and no attested credential session is available')
  } else if (targetAccountId) {
    await backgroundZcashWalletRuntime.ensureWalletCoreAccount(targetWalletId, targetAccountId)
  }
  await backgroundZcashWalletRuntime.waitForAccountReady(30000)

  return backgroundZcashWalletRuntime.getWalletCore(targetWalletId, targetAccountId || undefined)
}

export async function assertHardwareDAppBinding(
  request: NonNullable<Awaited<ReturnType<typeof readHardwareSignRequest>>>
): Promise<void> {
  if (backgroundState.walletLockCleanupPending) throw new Error('Wallet is locked')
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

export async function assertCurrentZcashNetworkEnabled(): Promise<void> {
  await rehydrateWalletStore()
  const { currentWalletId, currentAccountId, currentNetwork } = useWalletStore.getState()
  const account =
    currentWalletId && currentAccountId
      ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
      : null
  if (!account || !isAccountNetworkEnabled(account, currentNetwork, 'zcash')) {
    throw new Error('Zcash is not enabled for this account')
  }
  await credentialLifecycle.assertActiveAccountSupportsChain(
    currentWalletId!,
    currentAccountId!,
    'zcash'
  )
}

export async function requirePendingHardwareTransaction(
  request: HardwareSignRequest,
  transactionId: unknown
) {
  const { walletId, accountId, quoteBinding } = request
  if (typeof transactionId !== 'string' || !transactionId.trim()) {
    throw new Error('Missing transaction record')
  }
  const network = useWalletStore.getState().currentNetwork
  const accountKey = buildAccountKey(network, walletId, accountId)
  const transaction = await transactionRecorder.requirePendingTransaction(accountKey, transactionId)
  const binding = transaction.quoteBinding
  if (
    binding?.provider === 'rhea-cross-chain-dex' ||
    quoteBinding?.provider === 'rhea-cross-chain-dex'
  ) {
    if (
      network !== 'mainnet' ||
      transaction.type !== 'swap' ||
      request.kind !== 'swap' ||
      binding?.provider !== 'rhea-cross-chain-dex' ||
      quoteBinding?.provider !== binding.provider ||
      binding.quoteHandle !== quoteBinding.quoteHandle ||
      binding.executionId !== quoteBinding.executionId ||
      binding.depositAddress !== quoteBinding.depositAddress ||
      binding.userAction !== quoteBinding.userAction ||
      typeof binding.isCrossChain !== 'boolean' ||
      binding.isCrossChain !== quoteBinding.isCrossChain ||
      binding.destinationAsset !== quoteBinding.destinationAsset ||
      binding.destinationChain !== quoteBinding.destinationChain ||
      !safeBig(transaction.amount).eq(request.amount)
    )
      throw new Error('Hardware transaction does not match the RHEA Swap review')
  }
  return { accountKey, walletId, accountId, transactionId, amount: transaction.amount }
}

async function scheduleRheaSwapRecovery(scope: AccountScope) {
  const monitor = backgroundServices.rheaSwapTransactionMonitor
  if (!monitor) return
  await monitor
    .restorePendingZcashSwaps([scope])
    .catch(() => logger.warn('RHEA swap recovery deferred'))
  await chrome.alarms
    .create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
    .catch(() => logger.warn('RHEA swap recovery scheduling deferred'))
}

export async function recordHardwareBroadcast(
  request: HardwareSignRequest,
  pending: Awaited<ReturnType<typeof requirePendingHardwareTransaction>>,
  txHash: string
): Promise<void> {
  const { amount, ...scope } = pending
  const { monitorParams, kind } = request
  const binding = request.quoteBinding
  if (binding?.provider === 'rhea-cross-chain-dex' && binding.quoteHandle && binding.executionId) {
    await backgroundServices.rheaSwapSessions
      ?.recordTransactionSubmission(binding.quoteHandle, txHash, {
        ...scope,
        executionId: binding.executionId
      })
      .catch(() => logger.warn('Hardware RHEA submission recording deferred'))
  }
  await transactionRecorder
    .updateTransaction(scope.accountKey, scope.transactionId, {
      txHash,
      ...(monitorParams?.depositAddress ? { depositAddress: monitorParams.depositAddress } : {})
    })
    .catch(() => logger.warn('Hardware broadcast record update deferred'))
  if (request.quoteBinding?.provider === 'rhea-cross-chain-dex')
    await scheduleRheaSwapRecovery(scope)
  if (kind === 'swap' && monitorParams) {
    await transactionMonitor.addTransaction({ ...monitorParams, ...scope, amountIn: amount })
  } else {
    await zcashTxMonitor.addTransaction({ ...scope, txHash, amount, type: kind })
  }
}

export async function recordUncertainBroadcast(
  accountKey: string,
  transactionId: string,
  txHash: string,
  txHashes: string[] = [txHash]
): Promise<void> {
  await writeLocalActivity('legacy-zcash', accountKey, {
    kind: 'broadcast',
    id: transactionId,
    hash: txHash,
    hashes: txHashes,
    submissionUnknown: true
  })
}

/**
 * Build an unsigned PCZT for hardware signing in the background, using
 * the same sync-pause/account-restore coordination as software sends. The caller
 * persists the full PCZT in its trusted session binding and returns signer-only
 * data, so building during sync waits instead of failing with an uninitialized account.
 */
export async function handleHardwarePcztBuild(params: PcztBuildInput, siteBound = false) {
  const { walletId, accountId, kind, amount, maxTransfer, fundingSource } = params
  try {
    if (!siteBound) await assertActiveBackgroundAccountScope(walletId, accountId)
    const wallet = useWalletStore.getState().getWallet(walletId)
    const account = wallet?.accounts.find(item => item.id === accountId)
    const source = wallet?.keySource
    if (!account || !isZcashHardwareKeySource(source))
      throw new Error('Select an active hardware account')
    return await withTxSyncPause(walletId, async () => {
      const core = await prepareWalletCoreForTx(walletId, accountId, siteBound)
      if (kind === 'shield' || fundingSource === 'transparent')
        await prepareTransparentSpend(core, kind === 'send' && !maxTransfer ? amount : undefined)
      const built = await buildHardwarePczt(
        core,
        params,
        source,
        account.derivationIndex,
        vendor => signingAdapter(vendor)?.zcash
      )
      return { success: true as const, ...built }
    })
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Failed to build transaction'
    return {
      success: false as const,
      error: rawMessage.includes('SAPLING_UNSUPPORTED')
        ? rawMessage
        : getRetryableWalletRpcUserMessage(rawMessage)
    }
  }
}

const activeBackgroundZcashSends = new Set<string>()

/**
 * Handle Zcash on-chain transaction in background
 * Supports shield and shielded-pool sends, including Unshield transfers.
 * Executes WASM call and updates transaction status,
 * so the operation completes even if popup is closed.
 */
export async function readTaskZcashAccount(): Promise<TaskZcashAccount | null> {
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  const walletId = state.currentWalletId
  const accountId = state.currentAccountId
  const account = walletId && accountId ? state.getAccount(walletId, accountId) : undefined
  const shieldedAddress = account?.addresses.shielded
  if (
    !walletId ||
    !accountId ||
    !account ||
    !shieldedAddress ||
    !isAccountNetworkEnabled(account, state.currentNetwork, 'zcash')
  ) {
    return null
  }
  return {
    network: state.currentNetwork,
    walletId,
    accountId,
    accountKey: buildAccountKey(state.currentNetwork, walletId, accountId),
    shieldedAddress
  }
}

export function requireNativeZecSwaps(): ConfidentialFundingCoordinator {
  if (!backgroundState.confidentialFundingCoordinator)
    throw new Error('Zcash swaps are unavailable')
  return backgroundState.confidentialFundingCoordinator
}

// Task addresses funded from the active account's shielded ZEC, sent like a Swap page swap.
export const taskZcashFundingPort = createTaskZcashFundingPort({
  readAccount: readTaskZcashAccount,
  prepareSwap: input => requireNativeZecSwaps().prepareNativeZecIntentsSwap(input),
  getSwap: quoteId => requireNativeZecSwaps().getNativeZecIntentsSwap(quoteId),
  estimateFee: (account, to, amountZats) =>
    withZcashAccountOperation(account.walletId, async () => {
      await prepareWalletCoreForTx(account.walletId, account.accountId)
      const selected = useWalletStore.getState().getAccount(account.walletId, account.accountId)
      if (!selected) throw new Error('Account is no longer available')
      const client = getWorkerClient(account.walletId)
      const quote = await client.getFeeQuote(undefined, selected.derivationIndex)
      const fee = await client.estimateTransferFee({
        accountIndex: selected.derivationIndex,
        to,
        value: amountZats,
        memo: '',
        marginalFeeZats: marginalFeeForTier('standard', quote.standardMarginalFeeZats),
        feeQuoteId: quote.id,
        fundingSource: 'shielded'
      })
      return {
        feeZats: fee.feeZats,
        marginalFeeZats: Number(fee.marginalFeeZats),
        feeQuoteId: fee.feeQuote.id,
        expiresAt: fee.feeQuote.expiresAt
      }
    }),
  addTransaction: async (account, review, feeZec) =>
    (
      await transactionRecorder.addTransaction({
        accountKey: account.accountKey,
        transaction: {
          txHash: '',
          status: 'pending',
          type: 'swap',
          amount: review.amountZec,
          to: review.depositAddress,
          from: account.shieldedAddress,
          fromType: 'shielded',
          memo: '',
          fee: feeZec,
          timestamp: Date.now(),
          network: account.network,
          notified: false,
          quoteBinding: review.quoteBinding,
          depositAddress: review.depositAddress
        }
      })
    ).id,
  send: (account, transactionId, sendParams, fee) =>
    handleBackgroundZcashTx({
      action: 'send',
      walletId: account.walletId,
      accountId: account.accountId,
      accountKey: account.accountKey,
      transactionId,
      txType: 'swap',
      sendParams,
      marginalFeeZats: fee.marginalFeeZats,
      feeQuoteId: fee.feeQuoteId
    }),
  observeCompletion: (account, transactionId, listener) =>
    transactionRecorder.observeCompletion(account.accountKey, transactionId, listener),
  readStatus: (binding, account) =>
    readNativeZecIntentsSwapStatus(binding, {
      network: account.network,
      walletId: account.walletId,
      accountId: account.accountId
    }),
  sendExpired: async (account, depositAddress) => {
    const sends = (await loadTransactions(account.accountKey)).filter(
      record => record.type === 'swap' && record.depositAddress === depositAddress
    )
    return (
      sends.length > 0 &&
      sends.every(record => record.status === 'failed' && record.failureReason === 'expired')
    )
  }
})

export async function handleBackgroundZcashTx(params: {
  action: 'send' | 'shield'
  walletId: string
  accountId: string
  accountKey: string
  transactionId: string
  txType?: TransactionType
  sendParams?: SendTransactionParams
  nu8?: Nu8PaymentReview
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
}): Promise<void> {
  const {
    action,
    walletId,
    accountId,
    accountKey,
    transactionId,
    txType,
    sendParams,
    nu8,
    marginalFeeZats,
    feeQuoteId,
    monitorParams
  } = params
  const actionLabel = action === 'shield' ? 'Shield' : 'Send'
  const sendKey = action === 'send' ? JSON.stringify([accountKey, transactionId]) : undefined
  if (sendKey && activeBackgroundZcashSends.has(sendKey)) return
  if (sendKey) activeBackgroundZcashSends.add(sendKey)
  let onChainAmount = sendParams?.amount
  let broadcastTxHash: string | undefined
  let monitorRheaSwap = false
  let backgroundSendStarted = false
  let claimedNativeQuoteBinding: NativeZecIntentsSwapReview['quoteBinding'] | undefined
  logger.info(`Starting ${actionLabel} operation`, walletId, accountId)

  try {
    await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
    const scope = createZcashRecoveryScope(walletId, accountId)
    const assertPrepared =
      action === 'send' && nu8
        ? await backgroundZcashWalletRuntime.prepareNu8Send(
            walletId,
            accountId,
            height =>
              syncScheduler.runTransactionSettlement(scope.network, walletId, accountId, height),
            scope.isCurrent
          )
        : undefined
    await withZcashAccountOperation(walletId, async () => {
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      const approvedAccount = useWalletStore.getState().getAccount(walletId, accountId)
      if (!approvedAccount) throw new Error('Approved Zcash account is unavailable')
      const approvedAccountIndex = approvedAccount.derivationIndex
      const claim =
        action === 'send'
          ? await transactionRecorder.claimBackgroundSend({
              accountKey,
              transactionId,
              review: nu8,
              authorize: record =>
                backgroundZcashWalletRuntime.authorizeNu8Payment({
                  walletId,
                  accountId,
                  record,
                  txType,
                  send: sendParams,
                  review: nu8,
                  feeQuoteId,
                  marginalFeeZats
                })
            })
          : undefined
      if (action === 'send' && !claim) return
      backgroundSendStarted = Boolean(claim)
      assertPrepared?.()
      const pendingRecord =
        claim?.record ??
        (await transactionRecorder.requirePendingTransaction(accountKey, transactionId))
      monitorRheaSwap =
        txType === 'swap' && pendingRecord.quoteBinding?.provider === 'rhea-cross-chain-dex'
      const walletCore = await prepareWalletCoreForTx(walletId, accountId)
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

      let nativeIntentsQuote: NativeZecIntentsSwapReview | null | undefined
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
        const approvedFeeZats =
          pendingRecord.fee && parseDisplayUnitAmount(pendingRecord.fee, ZEC_DECIMALS)
        if (!sendParams || !approvedFeeZats || approvedFeeZats === '0') {
          throw new Error('Approved network fee is unavailable. Review the transaction again.')
        }
        const quoteBinding = pendingRecord.quoteBinding
        const nativeSwap = isNativeZecIntentsSwapBinding(quoteBinding)
        nativeIntentsQuote = nativeSwap
          ? await backgroundState.confidentialFundingCoordinator?.getNativeZecIntentsSwap(
              quoteBinding.quoteHandle
            )
          : null
        if (
          nativeSwap &&
          (!nativeIntentsQuote ||
            txType !== 'swap' ||
            !backgroundState.confidentialFundingCoordinator)
        ) {
          throw new Error('Native ZEC Intents quote is unavailable')
        }
        if (
          !nativeSwap &&
          quoteBinding?.provider === 'near-intents' &&
          quoteBinding.depositAddress &&
          (await backgroundState.confidentialFundingCoordinator?.hasNativeZecIntentsDeposit(
            quoteBinding.depositAddress
          ))
        ) {
          throw new Error('Native ZEC Intents quote is unavailable')
        }
        const submissionDeadline = nativeIntentsQuote
          ? await backgroundState.confidentialFundingCoordinator!.claimNativeZecIntentsSpend({
              walletId,
              accountId,
              transactionId,
              binding: quoteBinding!,
              to: sendParams.to,
              amount: sendParams.amount,
              fundingSource: sendParams.fundingSource ?? 'shielded',
              sourceAddress: nu8?.sourceAddress
            })
          : (claim?.submissionDeadline ??
            (quoteBinding?.provider === 'near-intents'
              ? readNearIntentsZcashDepositDeadline(quoteBinding, sendParams.to)
              : await readRheaZcashTransferDeadline(
                  quoteBinding,
                  sendParams.to,
                  sendParams.amount,
                  sendParams.fundingSource
                )))
        if (nativeIntentsQuote) {
          claimedNativeQuoteBinding = nativeIntentsQuote.quoteBinding
          await transactionRecorder.updateTransaction(accountKey, transactionId, {
            depositAddress: nativeIntentsQuote.depositAddress
          })
        }
        if (claim?.submissionDeadline !== undefined) {
          assertRheaSwapSubmissionDeadline(claim.submissionDeadline)
        }
        assertPrepared?.()
        const transferResult = await walletCore.sendTransaction(
          { ...sendParams, marginalFeeZats, feeQuoteId },
          approvedFeeZats,
          submissionDeadline,
          approvedAccountIndex,
          transactionContext,
          ordinaryTransparentSend,
          claim?.execution
        )
        const successfulTransfer = requireSuccessfulTransfer(transferResult)
        txid = successfulTransfer.txHash
        txHashes = successfulTransfer.txHashes
        broadcastTxHash = txid
      }
      logger.info(`${actionLabel} broadcast completed`, walletId, accountId)

      const expiryHeight = await computeExpiryHeight(() =>
        withTimeout(walletCore.getLatestBlock(), 3_000, 'Transaction expiry height')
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
        const { transactions } = await writeLocalActivity('legacy-zcash', accountKey, {
          kind: 'broadcast',
          id: transactionId,
          hash: txid,
          hashes: txHashes,
          expiryHeight
        })
        const broadcast = transactions.find(record => record.id === transactionId)
        if (broadcast)
          backgroundZcashWalletRuntime.applyBroadcastBalance(walletId, accountId, broadcast)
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

      if (monitorRheaSwap) {
        await scheduleRheaSwapRecovery({ accountKey, walletId, accountId })
        monitorRheaSwap = false
      }
      transactionRecorder.publishCompletion(accountKey, transactionId, { txHash: txid })

      const statusMessage: TransactionStatusUpdatedMessage = {
        type: 'TRANSACTION_STATUS_UPDATED',
        accountKey,
        transactionId,
        status: 'pending'
      }
      chrome.runtime.sendMessage(statusMessage).catch(() => {})
    })

    if (walletId && accountId && (action === 'shield' || backgroundSendStarted)) {
      void refreshAfterOnChainBroadcast(walletId).catch(error => {
        logger.warn('Post-send balance refresh failed', walletId, accountId)
        console.error('[Background] refreshAfterOnChainBroadcast failed:', error)
      })
    }
  } catch (error: any) {
    if (isTransactionSubmissionUnknown(error)) {
      broadcastTxHash = error.txId
      await getTrustedChainAdapter({
        family: 'zcash',
        capability: 'recovery',
        scope: zcashTxMonitor
      }).recovery.recoverUncertainSend({ accountKey, walletId, accountId }, transactionId, error)
      transactionRecorder.publishPendingCompletion(accountKey, transactionId)
      return
    }
    if (broadcastTxHash) {
      transactionRecorder.publishCompletion(accountKey, transactionId, { txHash: broadcastTxHash })
      return
    }
    if (
      await transactionRecorder
        .replayBackgroundCompletion(accountKey, transactionId)
        .catch(() => false)
    )
      return
    if (
      error instanceof ZcashSyncRequiredError &&
      createZcashRecoveryScope(walletId, accountId).isCurrent()
    ) {
      syncScheduler.onRequestSync()
    }
    if (
      transactionRecorder.reportUnclaimedReviewFailure({
        accountKey,
        transactionId,
        review: nu8,
        backgroundSendStarted,
        error
      })
    )
      return
    const rejectedBeforeBroadcast = backgroundSendStarted && isZcashPreBroadcastError(error)
    if (rejectedBeforeBroadcast) {
      const discarded = await transactionRecorder
        .discardUnsubmittedSend(accountKey, transactionId)
        .catch(() => false)
      if (discarded) {
        if (claimedNativeQuoteBinding?.recipientType === 'CONFIDENTIAL_INTENTS') {
          await markNativeZecIntentsSwapTerminal(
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
        transactionRecorder.publishCompletion(accountKey, transactionId, {
          error: error.message,
          errorCode: error.code
        })
        return
      }
    }
    if (error instanceof TimeoutError || rejectedBeforeBroadcast) {
      transactionRecorder.publishPendingCompletion(accountKey, transactionId)
      return
    }
    logger.error(`${actionLabel} failed:`, walletId, accountId, error)

    const rawMessage = error?.message || `${actionLabel} failed`
    const userMessage = getRetryableWalletRpcUserMessage(rawMessage)

    try {
      await transactionRecorder.updateTransaction(
        accountKey,
        transactionId,
        zcashSubmissionFailure(error),
        { onlyIfUnsubmitted: action === 'send' && !backgroundSendStarted }
      )
    } catch (e) {
      logger.error(`Failed to update ${actionLabel} transaction status:`, walletId, accountId)
    }

    transactionRecorder.publishCompletion(accountKey, transactionId, { error: userMessage })
  } finally {
    if (monitorRheaSwap && broadcastTxHash)
      await scheduleRheaSwapRecovery({ accountKey, walletId, accountId })
    if (sendKey) activeBackgroundZcashSends.delete(sendKey)
  }
}
