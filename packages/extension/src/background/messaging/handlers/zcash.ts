import { backgroundState, runtimeNetworkReady } from '../../bootstrap/runtime-state'
import {
  assertActiveBackgroundAccountScope,
  createZcashRecoveryScope,
  handleResyncZcashWallet as resyncZcashWallet,
  withSelectedZcashAccountOperation,
  withZcashAccountOperation
} from '../../account/account-operations'
import {
  assertCurrentZcashNetworkEnabled,
  assertHardwareDAppBinding,
  ensurePendingHardwareTransactionRecord,
  handleBackgroundZcashTx as runBackgroundZcashTx,
  handleHardwarePcztBuild as buildHardwarePczt,
  prepareWalletCoreForTx,
  recordUncertainBroadcast
} from '../../chains/zcash/background-zcash-tx'
import { restoreBackgroundZcashRuntimeFromSession } from '../../dapp/dapp-entry'
import { acceptsHardwarePcztSender } from '../sender-guards'
import { dappHandler } from '../../dapp/dapp-handler'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { logger, traceDebugStage } from '@/lib/logger'
import { bindHardwarePcztSubmission } from '@/infrastructure/keyring/zcash-device-adapter'
import { toHardwarePcztError } from '@/core/zcash/hardware-pczt'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import { useWalletStore, rehydrateWalletStore, waitForHydration } from '@/store/wallet-store'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import { waitForAccountDataHydration } from '@/store/account-data-store'
import { syncScheduler, withTxSyncPause } from '../../sync/sync-scheduler'
import {
  clearPreparedHardwareSignRequest,
  consumePreparedHardwareSignRequest,
  hardwareSignRequestDeadline,
  isHardwareSignRequestFresh,
  readHardwareSignRequest,
  writePreparedHardwareSignRequest
} from '@/lib/hardware-tab'
import { buildAccountKey } from '@/core/wallet/account-scope'
import {
  isTransactionSubmissionUnknown,
  isZcashPreBroadcastError
} from '@/core/zcash/transfer-result'
import { credentialSession } from '../../wallet/credential-session'
import { readRheaZcashTransferDeadline } from '../../swap/rhea/rhea-swap'
import { accountContextTransition } from '../../account/account-context-transition'
import { handleZcashVotingMessage } from '../../chains/zcash/zcash-voting-messages'
import { runWithSigningHost } from '../../hardware/signing-host'
import { signingAdapter } from '../../hardware/registry'
import { TRANSACTION_PENDING_MESSAGE } from '@/lib/transaction-status-copy'
import { TimeoutError } from '@/lib/async-utils'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleRunZcashVoting: RuntimeHandler = (message, _sender, sendResponse) => {
  return handleZcashVotingMessage(message, sendResponse, {
    accountNetworksCoordinator: backgroundState.accountNetworksCoordinator,
    assertActiveBackgroundAccountScope,
    prepareWalletCoreForTx
  })
}

const handleResyncZcashWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  const scope = createZcashRecoveryScope(message.walletId, message.accountId)
  scope
    .assertCurrent()
    .then(() =>
      syncScheduler.runRecoveryStep(scope.walletId, () =>
        resyncZcashWallet(scope, message.birthdayHeight)
      )
    )
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Zcash resync failed'
      })
    )
  return true
}

const handleGetZcashSeedPhrase: RuntimeHandler = (message, _sender, sendResponse) => {
  void rehydrateWalletStore()
    .then(() => backgroundZcashWalletRuntime.getSeedPhrase(message.password, message.walletId))
    .then(seedPhrase => sendResponse({ success: true, seedPhrase }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Failed to retrieve seed phrase'
      })
    )
  return true
}

const handleGetZcashBlockByTime: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundZcashWalletRuntime
    .getBlockByTime(message.timestamp)
    .then(height => sendResponse({ success: true, height }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to resolve Zcash block height'
      })
    )
  return true
}

const handleGetZcashBlockTime: RuntimeHandler = (message, _sender, sendResponse) => {
  backgroundZcashWalletRuntime
    .getBlockTime(message.height)
    .then(timestamp => sendResponse({ success: true, timestamp }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to resolve Zcash block time'
      })
    )
  return true
}

const handleResolveZcashBirthdayHeight: RuntimeHandler = (message, _sender, sendResponse) => {
  accountContextTransition
    .runActiveOperation(async () => {
      await rehydrateWalletStore()
      await backgroundZcashWalletRuntime.initialize()
      if (backgroundZcashWalletRuntime.isLocked()) await restoreBackgroundZcashRuntimeFromSession()
      return backgroundZcashWalletRuntime.resolveBirthdayHeight(message.walletId, message.accountId)
    })
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to resolve wallet birthday height'
      })
    )
  return true
}

function respondWithZcashFeeEstimate(
  sendResponse: (response?: unknown) => void,
  operation: Promise<object>
) {
  operation
    .then(result => sendResponse({ success: true, ...result }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to estimate Zcash transfer',
        ...(isZcashPreBroadcastError(error) ? { errorCode: error.code } : {})
      })
    )
}

function createZcashFeeMeasure(message: { debugRequestId?: unknown }) {
  const debugRequestId =
    typeof message.debugRequestId === 'string' ? message.debugRequestId : undefined
  return <T>(stage: string, operation: () => Promise<T>): Promise<T> =>
    debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
}

const handleEstimateZcashTransferFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const activeWalletId = useWalletStore.getState().currentWalletId || undefined
  const measure = createZcashFeeMeasure(message)
  const estimate = (assertRetryScope?: () => void) =>
    withSelectedZcashAccountOperation(activeWalletId, async (walletId, accountId, accountKey) => {
      const core = await measure('background-prepare-wallet-core', () =>
        prepareWalletCoreForTx(walletId, accountId)
      )
      assertRetryScope?.()
      const quote = await backgroundZcashWalletRuntime.estimatePayment(
        walletId,
        accountId,
        core,
        message
      )
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      return quote
    })
  respondWithZcashFeeEstimate(
    sendResponse,
    measure('background-account-transition', () =>
      backgroundZcashWalletRuntime.runPaymentQuoteWithCatchUp(estimate, (...scope) =>
        syncScheduler.runTransactionSettlement(...scope)
      )
    )
  )
  return true
}

const handleEstimateZcashMaxTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const activeWalletId = useWalletStore.getState().currentWalletId || undefined
  const measure = createZcashFeeMeasure(message)
  const estimate = (assertRetryScope?: () => void) =>
    withSelectedZcashAccountOperation(activeWalletId, async (walletId, accountId, accountKey) => {
      const core = await measure('background-prepare-wallet-core', () =>
        prepareWalletCoreForTx(walletId, accountId)
      )
      assertRetryScope?.()
      const quote = await backgroundZcashWalletRuntime.estimatePayment(
        walletId,
        accountId,
        core,
        message
      )
      await assertActiveBackgroundAccountScope(walletId, accountId, accountKey)
      return quote
    })
  respondWithZcashFeeEstimate(
    sendResponse,
    measure('background-account-transition', () =>
      backgroundZcashWalletRuntime.runPaymentQuoteWithCatchUp(estimate, (...scope) =>
        syncScheduler.runTransactionSettlement(...scope)
      )
    )
  )
  return true
}

const handleEstimateZcashShieldFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const activeWalletId = useWalletStore.getState().currentWalletId || undefined
  const measure = createZcashFeeMeasure(message)
  respondWithZcashFeeEstimate(
    sendResponse,
    measure('background-account-transition', () =>
      withSelectedZcashAccountOperation(activeWalletId, async (walletId, accountId) => {
        await measure('background-prepare-wallet-core', () =>
          prepareWalletCoreForTx(walletId, accountId)
        )
        return measure('background-estimate-shield-fee', () =>
          backgroundZcashWalletRuntime.estimateShieldFee(
            message.marginalFeeZats,
            message.feeQuoteId
          )
        )
      })
    )
  )
  return true
}

const handleGetZcashFeeQuote: RuntimeHandler = (_message, _sender, sendResponse) => {
  withSelectedZcashAccountOperation(
    undefined,
    async (walletId, accountId) => {
      const core = await prepareWalletCoreForTx(walletId, accountId)
      return core.getFeeQuote()
    },
    core => core.getFeeQuote()
  )
    .then(feeQuote => sendResponse({ success: true, feeQuote }))
    .catch(error => sendResponse({ error: error instanceof Error ? error.message : String(error) }))
  return true
}

const handleWaitForZcashAccountReady: RuntimeHandler = (message, _sender, sendResponse) => {
  withSelectedZcashAccountOperation(
    undefined,
    async () => {
      await assertCurrentZcashNetworkEnabled()
      await rehydrateWalletStore()
      await backgroundZcashWalletRuntime.initialize()
      if (
        backgroundZcashWalletRuntime.isLocked() &&
        !(await restoreBackgroundZcashRuntimeFromSession())
      ) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }
      await backgroundZcashWalletRuntime.waitForAccountReady(message.timeoutMs)
    },
    async () => {}
  )
    .then(() => sendResponse({ success: true }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Zcash account initialization failed'
      })
    )
  return true
}

const handleRotateZcashShieldedAddress: RuntimeHandler = (message, _sender, sendResponse) => {
  withZcashAccountOperation(message.walletId, async () => {
    await assertActiveBackgroundAccountScope(message.walletId, message.accountId)
    await prepareWalletCoreForTx(message.walletId, message.accountId)
    const addresses = await backgroundZcashWalletRuntime.rotateShieldedReceiveAddress(
      message.walletId,
      message.accountId
    )
    await dappHandler.notifyAccountAddressesChanged({
      walletId: message.walletId,
      accountId: message.accountId,
      accounts: {
        transparent: addresses.transparent,
        shielded: addresses.shielded
      }
    })
    return addresses
  })
    .then(addresses => sendResponse({ success: true, addresses }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to rotate shielded receive address'
      })
    )
  return true
}

const handleSetZcashShieldedAddress: RuntimeHandler = (message, _sender, sendResponse) => {
  accountContextTransition
    .runActiveOperation(async () => {
      await assertActiveBackgroundAccountScope(message.walletId, message.accountId)
      if (!(await credentialSession.hasUnlockSession())) {
        throw new Error('Wallet is locked. Please unlock and try again.')
      }
      const addresses = await backgroundZcashWalletRuntime.setShieldedReceiveAddress(
        message.walletId,
        message.accountId,
        message.shielded
      )
      await dappHandler.notifyAccountAddressesChanged({
        walletId: message.walletId,
        accountId: message.accountId,
        accounts: { transparent: addresses.transparent, shielded: addresses.shielded }
      })
      return addresses
    })
    .then(addresses => sendResponse({ success: true, addresses }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to select shielded receive address'
      })
    )
  return true
}

const handleGetSyncState: RuntimeHandler = (message, _sender, sendResponse) => {
  void Promise.all([runtimeNetworkReady, waitForHydration(), waitForAccountDataHydration()])
    .then(([network]) => {
      sendResponse(syncScheduler.getSyncState(message.walletId, message.accountId, network))
    })
    .catch(() => sendResponse({ error: 'Unable to read Zcash sync state' }))
  return true
}

const handleAbortSync: RuntimeHandler = (message, _sender, sendResponse) => {
  syncScheduler.abortSync(message.walletId)
  sendResponse({ success: true })
  return true
}

const handleBackgroundSync: RuntimeHandler = (_message, _sender, sendResponse) => {
  rehydrateWalletStore()
    .catch(() => {})
    .then(() => syncScheduler.onRequestSync())
    .catch(console.warn)
  sendResponse({ success: true })
  return true
}

const handleBackgroundZcashTx: RuntimeHandler = (message, _sender, sendResponse) => {
  // Execute Zcash on-chain tx in background - survives popup close
  void runBackgroundZcashTx(message).catch(console.warn)
  sendResponse({ success: true })
  return true
}

const handleHwPcztBuild: RuntimeHandler = (message, sender, sendResponse) => {
  if (!acceptsHardwarePcztSender(sender)) {
    sendResponse({ success: false, error: 'Unauthorized hardware signing sender' })
    return true
  }
  // Build the hardware PCZT in the background so sync is paused and the
  // account is restored before building (avoids "Account not initialized").
  const readMatchingRequest = async () => {
    const request = await readHardwareSignRequest(message.requestId)
    if (
      !request ||
      !isHardwareSignRequestFresh(request) ||
      request.kind !== message.kind ||
      request.walletId !== message.walletId ||
      request.accountId !== message.accountId ||
      request.to !== message.to ||
      request.amount !== message.amount ||
      request.maxTransfer !== message.maxTransfer ||
      request.memo !== message.memo ||
      request.fundingSource !== message.fundingSource ||
      request.marginalFeeZats !== message.marginalFeeZats ||
      request.feeQuoteId !== message.feeQuoteId
    ) {
      throw new Error('Hardware signing request expired or does not match this transaction.')
    }
    return request
  }
  void runWithSigningHost(sender, () =>
    readMatchingRequest().then(async request => {
      const validateReview = async () => {
        const current = await readMatchingRequest()
        if (JSON.stringify(current) !== JSON.stringify(request))
          throw new Error('Hardware signing request changed. Review again.')
      }
      if (
        request.quoteBinding?.provider === 'near-intents' &&
        request.quoteBinding.recipientType === 'CONFIDENTIAL_INTENTS'
      ) {
        const coordinator = backgroundState.confidentialFundingCoordinator
        if (!coordinator || request.kind !== 'swap' || request.dappRequestId)
          throw new Error('Native ZEC Confidential swap is unavailable')
        await coordinator.authorizeNativeZecHardwareSpend(
          {
            ...request,
            binding: request.quoteBinding,
            expiresAt: hardwareSignRequestDeadline(request)
          },
          validateReview
        )
      }
      return accountContextTransition.runActiveOperation(async () => {
        await validateReview()
        await clearPreparedHardwareSignRequest(message.requestId)
        if (request.dappRequestId) await assertHardwareDAppBinding(request)
        const built = await buildHardwarePczt(message, Boolean(request.dappRequestId))
        if (!built.success) return built
        if (request.dappRequestId) await assertHardwareDAppBinding(request)
        await writePreparedHardwareSignRequest(message.requestId, { request, ...built.prepared })
        return { success: true as const, ...built.review }
      })
    })
  )
    .then(sendResponse)
    .catch(err =>
      sendResponse({ success: false, error: err?.message || 'Failed to build transaction' })
    )
  return true
}

function submitHardwarePczt(
  message: any,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) {
  if (!acceptsHardwarePcztSender(sender)) {
    sendResponse({ success: false, error: 'Unauthorized hardware signing sender' })
    return true
  }
  let retryable = true
  accountContextTransition
    .runActiveOperation(async () => {
      const binding = bindHardwarePcztSubmission(
        message,
        await consumePreparedHardwareSignRequest(message.requestId),
        vendor => signingAdapter(vendor)?.zcash
      )
      retryable = binding.retryable
      if (binding.error) throw binding.error
      const { request, fullPcztBase64 } = binding.prepared
      if (!isHardwareSignRequestFresh(request)) {
        throw new Error('Hardware signing request expired.')
      }
      if (request.dappRequestId) await assertHardwareDAppBinding(request)
      else await assertActiveBackgroundAccountScope(request.walletId, request.accountId)
      const wallet = useWalletStore.getState().getWallet(request.walletId)
      const account = wallet?.accounts.find(item => item.id === request.accountId)
      if (wallet?.keySource !== binding.vendor || !account) {
        throw new Error('Hardware account is no longer active')
      }
      const resolveSignedPczt = binding.prepareSignature(account.derivationIndex)
      return withTxSyncPause(request.walletId, async () => {
        await ensurePendingHardwareTransactionRecord(
          request.walletId,
          request.accountId,
          message.transactionId
        )
        const walletCore = await prepareWalletCoreForTx(
          request.walletId,
          request.accountId,
          Boolean(request.dappRequestId)
        )
        const signed = await resolveSignedPczt(walletCore)
        try {
          const deadline =
            request.quoteBinding?.provider === 'near-intents'
              ? await backgroundState.confidentialFundingCoordinator?.claimNativeZecIntentsSpend({
                  walletId: request.walletId,
                  accountId: request.accountId,
                  transactionId: message.transactionId,
                  binding: request.quoteBinding,
                  to: request.to ?? '',
                  amount: request.amount,
                  fundingSource: request.fundingSource ?? ''
                })
              : await readRheaZcashTransferDeadline(
                  request.quoteBinding,
                  request.to,
                  request.amount,
                  request.fundingSource
                )
          if (request.quoteBinding?.provider === 'near-intents' && !deadline) {
            throw new Error('Native ZEC Intents quote is unavailable')
          }
          if (request.quoteBinding?.provider === 'near-intents') {
            await transactionRecorder.updateTransaction(
              buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
              message.transactionId,
              { depositAddress: request.quoteBinding.depositAddress }
            )
          }
          if (request.dappRequestId) await assertHardwareDAppBinding(request)
          if (backgroundState.walletLockCleanupPending) throw new Error('Wallet is locked')
          return await walletCore.pcztProveSend(fullPcztBase64, signed, deadline)
        } catch (error) {
          if (isTransactionSubmissionUnknown(error)) {
            await recordUncertainBroadcast(
              buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
              message.transactionId as string,
              error.txId
            ).catch(() => logger.error('Uncertain hardware broadcast could not be recorded'))
          }
          throw error
        }
      })
    })
    .then(txHash => sendResponse({ success: true, txHash }))
    .catch(error => {
      logger.error(
        `[Hardware signing] PCZT submission failed: ${formatHardwareSigningError(toHardwarePcztError('prepare', error))}`
      )
      const completionPending =
        error instanceof TimeoutError || isTransactionSubmissionUnknown(error)
      sendResponse({
        success: false,
        error: completionPending
          ? TRANSACTION_PENDING_MESSAGE
          : error instanceof Error
            ? error.message
            : formatHardwareSigningError(error),
        completionPending,
        retryable
      })
    })
  return true
}

const handleSubmitHardwarePczt: RuntimeHandler = (message, sender, sendResponse) =>
  submitHardwarePczt(message, sender, sendResponse)

const handleSubmitLedgerSignatures: RuntimeHandler = (message, sender, sendResponse) =>
  submitHardwarePczt(message, sender, sendResponse)

export const zcashExtensionHandlers: RuntimeHandlerMap = {
  RUN_ZCASH_VOTING: handleRunZcashVoting
}

export const zcashHandlers: RuntimeHandlerMap = {
  RESYNC_ZCASH_WALLET: handleResyncZcashWallet,
  GET_ZCASH_SEED_PHRASE: handleGetZcashSeedPhrase,
  GET_ZCASH_BLOCK_BY_TIME: handleGetZcashBlockByTime,
  GET_ZCASH_BLOCK_TIME: handleGetZcashBlockTime,
  RESOLVE_ZCASH_BIRTHDAY_HEIGHT: handleResolveZcashBirthdayHeight,
  ESTIMATE_ZCASH_TRANSFER_FEE: handleEstimateZcashTransferFee,
  ESTIMATE_ZCASH_MAX_TRANSFER: handleEstimateZcashMaxTransfer,
  ESTIMATE_ZCASH_SHIELD_FEE: handleEstimateZcashShieldFee,
  GET_ZCASH_FEE_QUOTE: handleGetZcashFeeQuote,
  WAIT_FOR_ZCASH_ACCOUNT_READY: handleWaitForZcashAccountReady,
  ROTATE_ZCASH_SHIELDED_ADDRESS: handleRotateZcashShieldedAddress,
  SET_ZCASH_SHIELDED_ADDRESS: handleSetZcashShieldedAddress,
  GET_SYNC_STATE: handleGetSyncState,
  ABORT_SYNC: handleAbortSync,
  BACKGROUND_SYNC: handleBackgroundSync,
  BACKGROUND_ZCASH_TX: handleBackgroundZcashTx,
  HW_PCZT_BUILD: handleHwPcztBuild,
  SUBMIT_HARDWARE_PCZT: handleSubmitHardwarePczt,
  SUBMIT_LEDGER_SIGNATURES: handleSubmitLedgerSignatures
}
