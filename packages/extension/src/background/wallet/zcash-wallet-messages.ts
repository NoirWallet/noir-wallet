import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { accountContextTransition } from './account-context-transition'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { traceDebugStage } from '@/lib/logger'
import { isZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import { rotateZcashShieldedAddress } from './zcash-address-rotation'
import {
  assertActiveBackgroundAccountScope,
  type createZcashAccountOperations
} from './zcash-account-operations'
import { credentialSession } from './credentials/credential-session'
import { dappHandler } from '../dapp/dapp-handler'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { WalletSessionLifecycle } from './session-lifecycle'

type Dependencies = Pick<
  ReturnType<typeof createZcashAccountOperations>,
  | 'handleResyncZcashWallet'
  | 'prepareWalletCoreForTx'
  | 'withSelectedZcashAccountOperation'
  | 'withZcashAccountOperation'
> & {
  assertCurrentZcashNetworkEnabled: () => Promise<void>
  walletSessionLifecycle: Pick<WalletSessionLifecycle, 'restoreRuntimeFromSession'>
}

export function createZcashWalletHandlers({
  assertCurrentZcashNetworkEnabled,
  handleResyncZcashWallet,
  prepareWalletCoreForTx,
  walletSessionLifecycle,
  withSelectedZcashAccountOperation,
  withZcashAccountOperation
}: Dependencies) {
  const estimateFee: MessageHandler = (message, _sender, sendResponse) => {
    const activeWalletId = useWalletStore.getState().currentWalletId || undefined
    const debugRequestId =
      typeof message.debugRequestId === 'string' ? message.debugRequestId : undefined
    const measure = <T>(stage: string, operation: () => Promise<T>): Promise<T> =>
      debugRequestId ? traceDebugStage(debugRequestId, stage, operation) : operation()
    measure('background-account-transition', () =>
      withSelectedZcashAccountOperation(activeWalletId, async (walletId, accountId) => {
        await measure('background-prepare-wallet-core', () =>
          prepareWalletCoreForTx(walletId, accountId)
        )
        if (message.type === 'ESTIMATE_ZCASH_SHIELD_FEE') {
          return measure('background-estimate-shield-fee', () =>
            backgroundZcashWalletRuntime.estimateShieldFee(
              message.marginalFeeZats,
              message.feeQuoteId
            )
          )
        }
        if (message.type === 'ESTIMATE_ZCASH_MAX_TRANSFER') {
          return measure('background-estimate-maximum', () =>
            backgroundZcashWalletRuntime.estimateMaxTransfer(
              message.to,
              message.memo,
              message.marginalFeeZats,
              message.fundingSource,
              debugRequestId,
              message.feeQuoteId
            )
          )
        }
        return measure('background-estimate-fee', () =>
          backgroundZcashWalletRuntime.estimateTransferFee(
            message.to,
            message.amount,
            message.memo,
            message.marginalFeeZats,
            message.fundingSource,
            debugRequestId,
            message.feeQuoteId
          )
        )
      })
    )
      .then(result => sendResponse({ success: true, ...result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to estimate Zcash transfer',
          ...(isZcashPreBroadcastError(error) ? { errorCode: error.code } : {})
        })
      )
    return true
  }
  return {
    RESYNC_ZCASH_WALLET(message, _sender, sendResponse) {
      handleResyncZcashWallet(message.walletId, message.accountId, message.birthdayHeight)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Zcash resync failed'
          })
        )
      return true
    },
    GET_ZCASH_BLOCK_BY_TIME(message, _sender, sendResponse) {
      backgroundZcashWalletRuntime
        .getBlockByTime(message.timestamp)
        .then(height => sendResponse({ success: true, height }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to resolve Zcash block height'
          })
        )
      return true
    },
    GET_ZCASH_BLOCK_TIME(message, _sender, sendResponse) {
      backgroundZcashWalletRuntime
        .getBlockTime(message.height)
        .then(timestamp => sendResponse({ success: true, timestamp }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to resolve Zcash block time'
          })
        )
      return true
    },
    RESOLVE_ZCASH_BIRTHDAY_HEIGHT(message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(async () => {
          await rehydrateWalletStore()
          await backgroundZcashWalletRuntime.initialize()
          if (backgroundZcashWalletRuntime.isLocked())
            await walletSessionLifecycle.restoreRuntimeFromSession()
          return backgroundZcashWalletRuntime.resolveBirthdayHeight(
            message.walletId,
            message.accountId
          )
        })
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error ? error.message : 'Unable to resolve wallet birthday height'
          })
        )
      return true
    },
    ESTIMATE_ZCASH_TRANSFER_FEE: estimateFee,
    ESTIMATE_ZCASH_MAX_TRANSFER: estimateFee,
    ESTIMATE_ZCASH_SHIELD_FEE: estimateFee,
    GET_ZCASH_FEE_QUOTE(_message, _sender, sendResponse) {
      withSelectedZcashAccountOperation(undefined, async (walletId, accountId) => {
        const core = await prepareWalletCoreForTx(walletId, accountId)
        return core.getFeeQuote()
      })
        .then(feeQuote => sendResponse({ success: true, feeQuote }))
        .catch(error =>
          sendResponse({ error: error instanceof Error ? error.message : String(error) })
        )
      return true
    },
    WAIT_FOR_ZCASH_ACCOUNT_READY(message, _sender, sendResponse) {
      withSelectedZcashAccountOperation(undefined, async () => {
        await assertCurrentZcashNetworkEnabled()
        await rehydrateWalletStore()
        await backgroundZcashWalletRuntime.initialize()
        if (
          backgroundZcashWalletRuntime.isLocked() &&
          !(await walletSessionLifecycle.restoreRuntimeFromSession())
        ) {
          throw new Error('Wallet is locked. Please unlock and try again.')
        }
        await backgroundZcashWalletRuntime.waitForAccountReady(message.timeoutMs)
      })
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Zcash account initialization failed'
          })
        )
      return true
    },
    ROTATE_ZCASH_SHIELDED_ADDRESS(message, _sender, sendResponse) {
      rotateZcashShieldedAddress(
        { walletId: message.walletId, accountId: message.accountId },
        {
          withAccountOperation: withZcashAccountOperation,
          assertActiveAccount: assertActiveBackgroundAccountScope,
          prepareAccount: prepareWalletCoreForTx
        }
      )
        .then(addresses => sendResponse({ success: true, addresses }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error ? error.message : 'Unable to rotate shielded receive address'
          })
        )
      return true
    },
    SET_ZCASH_SHIELDED_ADDRESS(message, _sender, sendResponse) {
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
            error:
              error instanceof Error ? error.message : 'Unable to select shielded receive address'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}
