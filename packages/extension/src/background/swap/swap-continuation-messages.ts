import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { parseTransactionId } from '@/core/transactions/domain'
import { CombinedEvmSwapReviewError, type CombinedEvmSwap } from './combined-evm-swap'
import { mapEvmWalletRuntimeError } from '../transactions/transfer/evm-wallet-runtime-error'
import { logger } from '@/lib/logger'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import {
  saveSwapApprovalContinuation,
  readSwapApprovalContinuation,
  continueSwapAfterApproval,
  clearSwapApprovalContinuation
} from '../approvals/swap-approval-continuation'
import { createSwapContinuationQuoteReader } from './quote-verification'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'

type Dependencies = Parameters<typeof createSwapContinuationQuoteReader>[0] & {
  combinedEvmSwap: Pick<CombinedEvmSwap, 'start' | 'get'>
  multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    'ready' | 'accountNetworksCoordinator' | 'evmTransferRouter'
  >
  multichainStartupReady: Promise<void>
}

export function createSwapContinuationHandlers({
  combinedEvmSwap,
  multichainRuntime,
  multichainStartupReady,
  requireCurrentPrivateSwapQuote,
  rheaSwapService
}: Dependencies) {
  const readActive = async () => {
    await rehydrateWalletStore()
    const state = useWalletStore.getState()
    const catalog = await multichainRuntime.accountNetworksCoordinator.readCatalog()
    const account = catalog?.accounts.find(candidate => candidate.active)
    return {
      network: state.currentNetwork,
      walletId: account?.walletId ?? null,
      accountId: account?.accountId ?? null
    }
  }
  const readQuote = createSwapContinuationQuoteReader({
    requireCurrentPrivateSwapQuote,
    rheaSwapService
  })

  const handleCombinedSwap: MessageHandler = (message, sender, sendResponse) => {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      sendResponse({ error: 'Unauthorized Swap sender' })
      return true
    }
    void multichainStartupReady
      .then(() => multichainRuntime.ready)
      .then(() =>
        message.type === 'START_COMBINED_EVM_SWAP'
          ? combinedEvmSwap.start(message.input)
          : combinedEvmSwap.get(parseTransactionId(message.transactionId))
      )
      .then(
        result => sendResponse({ result }),
        error => {
          if (message.type === 'START_COMBINED_EVM_SWAP') {
            const reason =
              error instanceof CombinedEvmSwapReviewError
                ? error.reason
                : mapEvmWalletRuntimeError(error).code
            logger.warn(`[Swap] ${message.type} failed (${reason})`)
          }
          sendResponse({ error: 'Swap review is unavailable. Review the Swap again.' })
        }
      )
    return true
  }

  const handleContinuation: MessageHandler = (message, sender, sendResponse) => {
    const type = message.type
    const canRead = getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
    if (!canRead) {
      sendResponse({ error: 'Unauthorized Swap continuation sender' })
      return true
    }
    void (async () => {
      if (type === 'SAVE_SWAP_APPROVAL_CONTINUATION') {
        if (!multichainRuntime.evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return saveSwapApprovalContinuation(
          message.input,
          multichainRuntime.evmTransferRouter,
          readActive
        )
      }
      if (typeof message.transactionId !== 'string') throw new Error('Invalid transaction ID')
      if (type === 'GET_SWAP_APPROVAL_CONTINUATION')
        return readSwapApprovalContinuation(message.transactionId, readActive)
      if (type === 'CONTINUE_SWAP_AFTER_APPROVAL') {
        if (!multichainRuntime.evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return continueSwapAfterApproval(
          message.transactionId,
          multichainRuntime.evmTransferRouter,
          readActive,
          readQuote
        )
      }
      await clearSwapApprovalContinuation(message.transactionId)
      return true
    })()
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Swap continuation failed' })
      )
    return true
  }
  return {
    START_COMBINED_EVM_SWAP: handleCombinedSwap,
    GET_COMBINED_EVM_SWAP: handleCombinedSwap,
    SAVE_SWAP_APPROVAL_CONTINUATION: handleContinuation,
    GET_SWAP_APPROVAL_CONTINUATION: handleContinuation,
    CONTINUE_SWAP_AFTER_APPROVAL: handleContinuation,
    CLEAR_SWAP_APPROVAL_CONTINUATION: handleContinuation
  } satisfies MessageHandlers
}
