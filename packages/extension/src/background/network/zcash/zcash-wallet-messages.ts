import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { accountContextTransition } from '../../account/account-context-transition'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { traceDebugStage } from '@/lib/logger'
import { isZcashPreBroadcastError } from '@/core/zcash/transfer-result'
import { rotateZcashShieldedAddress } from './zcash-address-rotation'
import {
  assertActiveBackgroundAccountScope,
  type createZcashAccountOperations
} from './zcash-account-operations'
import { credentialSession } from '../../wallet/session/credential-session'
import { dappHandler } from '../../dapp/shared/dapp-handler'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import type { WalletSessionLifecycle } from '../../wallet/session/session-lifecycle'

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
        if (message.action === 'estimate-shield-fee' && message.chain === 'zcash') {
          return measure('background-estimate-shield-fee', () =>
            backgroundZcashWalletRuntime.estimateShieldFee(
              message.marginalFeeZats,
              message.feeQuoteId
            )
          )
        }
        if (message.action === 'estimate-max' && message.chain === 'zcash') {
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
    'network/wallet|resync|zcash'(message, _sender, sendResponse) {
      handleResyncZcashWallet(message.walletId, message.accountId, message.birthdayHeight)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Zcash resync failed'
          })
        )
      return true
    },
    'network/wallet|block-by-time|zcash'(message, _sender, sendResponse) {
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
    'network/wallet|block-time|zcash'(message, _sender, sendResponse) {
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
    'network/wallet|birthday|zcash'(message, _sender, sendResponse) {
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
    'network/wallet|estimate-fee|zcash': estimateFee,
    'network/wallet|estimate-max|zcash': estimateFee,
    'network/wallet|estimate-shield-fee|zcash': estimateFee,
    'network/wallet|fee-quote|zcash'(_message, _sender, sendResponse) {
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
    'network/wallet|wait-ready|zcash'(message, _sender, sendResponse) {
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
    'network/wallet|rotate-address|zcash'(message, _sender, sendResponse) {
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
    'network/wallet|set-address|zcash'(message, _sender, sendResponse) {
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
