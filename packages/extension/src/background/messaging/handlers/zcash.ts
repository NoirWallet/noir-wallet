import { respondToAction } from '../types'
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
  requirePendingHardwareTransaction,
  recordHardwareBroadcast,
  handleBackgroundZcashTx as runBackgroundZcashTx,
  handleHardwarePcztBuild as buildHardwarePczt,
  prepareWalletCoreForTx,
  recordUncertainBroadcast
} from '../../chains/zcash/background-zcash-tx'
import { restoreBackgroundZcashRuntimeFromSession } from '../../dapp/dapp-entry'
import { acceptsHardwarePcztSender } from '../sender-guards'
import { dappHandler } from '../../dapp/dapp-handler'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createZcashCommands } from '../../chains/zcash/account-commands'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { isStoredAccountNetworkEnabled } from '@/lib/wallet-metadata-storage'
import { logger, traceDebugStage } from '@/lib/logger'
import { bindHardwarePcztSubmission } from '@/infrastructure/keyring/zcash-device-adapter'
import { toHardwarePcztError } from '@/infrastructure/keyring/hardware-pczt'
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
import { handleBirthdayMessage } from '@/services/birthday-registry/registry'
import { readRheaZcashTransferDeadline } from '../../swap/rhea/rhea-swap'
import {
  isNativeZecIntentsSwapBinding,
  readNearIntentsZcashDepositDeadline
} from '@/core/transactions/native-zec-intents-swap'
import { accountContextTransition } from '../../account/account-context-transition'
import { handleZcashVotingMessage } from '../../chains/zcash/zcash-voting-messages'
import { runWithSigningHost } from '../../hardware/signing-host'
import { signingAdapter } from '../../hardware/registry'
import { TRANSACTION_PENDING_MESSAGE } from '@/core/transactions/transaction-status-copy'
import { TimeoutError } from '@/lib/async-utils'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

function activeZcashCommands() {
  return createZcashCommands({
    network: DEFAULT_NETWORK,
    chains: createBuildAddressGatedChainRegistry(
      createInitialProductChainRegistry(DEFAULT_NETWORK)
    ),
    repository: new IndexedDbStorageV2Repository(),
    isNetworkEnabled: ({ keyDomainId, accountId, network, chainId }) =>
      isStoredAccountNetworkEnabled(keyDomainId, accountId, network, 'zcash', chainId)
  })
}

const handleResyncZcashWallet: RuntimeHandler = (message, _sender, sendResponse) => {
  return respondToAction(
    sendResponse,
    activeZcashCommands().resync({
      recovery: createZcashRecoveryScope(message.walletId, message.accountId),
      birthdayHeight: message.birthdayHeight,
      schedule: (id, run) => syncScheduler.runRecoveryStep(id, run),
      resync: resyncZcashWallet
    }),
    'Zcash resync failed'
  )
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

const estimateZcashPayment: RuntimeHandler = (message, _sender, sendResponse) => {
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

function requestBackgroundSync() {
  void rehydrateWalletStore()
    .catch(() => {})
    .then(() => syncScheduler.onRequestSync())
    .catch(console.warn)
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
        const pending = await requirePendingHardwareTransaction(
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
          const quoteBinding = request.quoteBinding
          const nativeSwap = isNativeZecIntentsSwapBinding(quoteBinding)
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
          const deadline = nativeSwap
            ? await backgroundState.confidentialFundingCoordinator?.claimNativeZecIntentsSpend({
                walletId: request.walletId,
                accountId: request.accountId,
                transactionId: message.transactionId,
                binding: quoteBinding,
                to: request.to ?? '',
                amount: request.amount,
                fundingSource: request.fundingSource ?? ''
              })
            : quoteBinding?.provider === 'near-intents'
              ? readNearIntentsZcashDepositDeadline(quoteBinding, request.to)
              : await readRheaZcashTransferDeadline(
                  quoteBinding,
                  request.to,
                  request.amount,
                  request.fundingSource
                )
          if (quoteBinding?.provider === 'near-intents' && !deadline) {
            throw new Error('Native ZEC Intents quote is unavailable')
          }
          if (quoteBinding?.provider === 'near-intents') {
            await transactionRecorder.updateTransaction(
              buildAccountKey(DEFAULT_NETWORK, request.walletId, request.accountId),
              message.transactionId,
              { depositAddress: quoteBinding.depositAddress }
            )
          }
          if (request.dappRequestId) await assertHardwareDAppBinding(request)
          if (backgroundState.walletLockCleanupPending) throw new Error('Wallet is locked')
          const txHash = await walletCore.pcztProveSend(fullPcztBase64, signed, deadline)
          await recordHardwareBroadcast(request, pending, txHash).catch(() =>
            logger.warn('Hardware broadcast monitoring deferred')
          )
          return txHash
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
    .then(txHash => {
      sendResponse({ success: true, txHash })
      requestBackgroundSync()
    })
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

export const zcashExtensionHandlers: RuntimeHandlerMap = {
  RUN_ZCASH_VOTING: (message, _sender, sendResponse) => {
    return handleZcashVotingMessage(message, sendResponse, {
      accountNetworksCoordinator: backgroundState.accountNetworksCoordinator,
      assertActiveBackgroundAccountScope,
      prepareWalletCoreForTx
    })
  }
}

const handleBirthday: RuntimeHandler = (message, _sender, sendResponse) => {
  void handleBirthdayMessage(message, credentialSession).then(sendResponse, () =>
    sendResponse({ error: 'Birthday Backup unavailable' })
  )
  return true
}

export const zcashHandlers: RuntimeHandlerMap = {
  RECOVER_ZCASH_BIRTHDAY: handleBirthday,
  RECOVER_ZCASH_ACCOUNT_BIRTHDAY: handleBirthday,
  ACK_ZCASH_BIRTHDAY_BACKUP: handleBirthday,
  GET_ZCASH_BIRTHDAY_BACKUP: handleBirthday,
  SET_ZCASH_BIRTHDAY_BACKUP: handleBirthday,
  RESYNC_ZCASH_WALLET: handleResyncZcashWallet,
  GET_ZCASH_SEED_PHRASE: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      rehydrateWalletStore().then(() =>
        backgroundZcashWalletRuntime.getSeedPhrase(message.password, message.walletId)
      ),
      'Failed to retrieve seed phrase',
      seedPhrase => ({ success: true, seedPhrase })
    ),
  GET_ZCASH_BLOCK_BY_TIME: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      backgroundZcashWalletRuntime.getBlockByTime(message.timestamp),
      'Unable to resolve Zcash block height',
      height => ({ success: true, height })
    ),
  GET_ZCASH_BLOCK_TIME: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      backgroundZcashWalletRuntime.getBlockTime(message.height),
      'Unable to resolve Zcash block time',
      timestamp => ({ success: true, timestamp })
    ),
  RESOLVE_ZCASH_BIRTHDAY_HEIGHT: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      accountContextTransition.runActiveOperation(async () => {
        await rehydrateWalletStore()
        await backgroundZcashWalletRuntime.initialize()
        if (backgroundZcashWalletRuntime.isLocked())
          await restoreBackgroundZcashRuntimeFromSession()
        return backgroundZcashWalletRuntime.resolveBirthdayHeight(
          message.walletId,
          message.accountId
        )
      }),
      'Unable to resolve wallet birthday height',
      result => ({ success: true, ...result })
    ),
  ESTIMATE_ZCASH_TRANSFER_FEE: estimateZcashPayment,
  ESTIMATE_ZCASH_MAX_TRANSFER: estimateZcashPayment,
  ESTIMATE_ZCASH_SHIELD_FEE: (message, _sender, sendResponse) => {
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
  },
  GET_ZCASH_FEE_QUOTE: (_message, _sender, sendResponse) => {
    withSelectedZcashAccountOperation(
      undefined,
      async (walletId, accountId) => {
        const core = await prepareWalletCoreForTx(walletId, accountId)
        return core.getFeeQuote()
      },
      core => core.getFeeQuote()
    )
      .then(feeQuote => sendResponse({ success: true, feeQuote }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : String(error) })
      )
    return true
  },
  WAIT_FOR_ZCASH_ACCOUNT_READY: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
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
      ),
      'Zcash account initialization failed'
    ),
  ROTATE_ZCASH_SHIELDED_ADDRESS: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      withZcashAccountOperation(message.walletId, async () => {
        if (backgroundZcashWalletRuntime.getNetwork() !== DEFAULT_NETWORK) {
          throw new Error('Zcash address rotation is unavailable')
        }
        const addresses = await activeZcashCommands().rotate(
          message.walletId,
          message.accountId,
          assertActiveBackgroundAccountScope,
          {
            prepare: prepareWalletCoreForTx,
            rotate: (walletId, accountId) =>
              backgroundZcashWalletRuntime.rotateShieldedReceiveAddress(walletId, accountId)
          }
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
      }),
      'Unable to rotate shielded receive address',
      addresses => ({ success: true, addresses })
    ),
  SET_ZCASH_SHIELDED_ADDRESS: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      accountContextTransition.runActiveOperation(async () => {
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
      }),
      'Unable to select shielded receive address',
      addresses => ({ success: true, addresses })
    ),
  GET_SYNC_STATE: (message, _sender, sendResponse) => {
    void Promise.all([runtimeNetworkReady, waitForHydration(), waitForAccountDataHydration()])
      .then(([network]) => {
        sendResponse(syncScheduler.getSyncState(message.walletId, message.accountId, network))
      })
      .catch(() => sendResponse({ error: 'Unable to read Zcash sync state' }))
    return true
  },
  ABORT_SYNC: (message, _sender, sendResponse) => {
    syncScheduler.abortSync(message.walletId)
    sendResponse({ success: true })
    return true
  },
  BACKGROUND_SYNC: (_message, _sender, sendResponse) => {
    requestBackgroundSync()
    sendResponse({ success: true })
    return true
  },
  BACKGROUND_ZCASH_TX: handleBackgroundZcashTx,
  HW_PCZT_BUILD: handleHwPcztBuild,
  SUBMIT_HARDWARE_PCZT: (message, sender, sendResponse) =>
    submitHardwarePczt(message, sender, sendResponse),
  SUBMIT_LEDGER_SIGNATURES: (message, sender, sendResponse) =>
    submitHardwarePczt(message, sender, sendResponse)
}
