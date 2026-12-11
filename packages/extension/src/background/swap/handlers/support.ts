import { runtimeFailure } from '@/background/runtime/response'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { getSafeRheaSwapRuntimeErrorMessage } from '@/services/clients/crosschain/error'
import type { RheaSwapTransactionMonitor } from '@/services/swap/dispatch'
import type { RheaSwapOperations } from '@/services/swap/operations'
import type { SwapApprovalContinuationActions } from '@/services/swap/continuation/approval-continuation-actions'

type SendResponse = (response: unknown) => void

export interface SwapMessageHandlerDeps {
  readonly rhea: RheaSwapOperations
  readonly continuation: SwapApprovalContinuationActions
  readonly combinedEvmSwap: {
    start(input: unknown): Promise<unknown>
    get(transactionId: string): Promise<unknown>
  }
  readonly multichainStartupReady: Promise<unknown>
  readonly getMultichainRuntimeReady: () => Promise<unknown>
  readonly mapEvmWalletRuntimeError: (
    error: unknown,
    operation?: string
  ) => { readonly code: string }
  readonly refreshNearIntentsProtocolAssets: (force?: boolean) => Promise<void>
  readonly getNearIntentsProtocolCatalogKey: () => string
  readonly rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
  readonly intentsProgress: {
    addTransaction(entry: {
      depositAddress: string
      tokenInSymbol: string
      tokenOutSymbol: string
      amountIn: string
      amountOut: string
      actionName?: string
      accountKey: string
      transactionId?: string
      originChain?: string
      destinationChain?: string
      walletId?: string
      accountId?: string
    }): Promise<unknown>
    getProgress(accountKey: string): Promise<unknown>
  }
}

export function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
}

export function quoteHandle(message: { quoteHandle?: unknown }): string {
  return message.quoteHandle as string
}

export function fingerprint(message: { payloadFingerprint?: unknown }): string {
  return message.payloadFingerprint as string
}

export function respondRhea(
  type: string,
  operation: Promise<unknown>,
  sendResponse: SendResponse,
  shape: 'result' | 'success'
): true {
  void operation.then(
    result => sendResponse(shape === 'success' ? { success: true } : result),
    error => {
      const safeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
      console.error('[RHEA Swap] Request failed', {
        operation: type,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorMessage: safeMessage
      })
      sendResponse(runtimeFailure(safeMessage))
    }
  )
  return true
}

export function respondResult(
  operation: Promise<unknown>,
  sendResponse: SendResponse,
  fallback: string
): true {
  void operation.then(
    result => sendResponse(result),
    error => sendResponse(runtimeFailure(error instanceof Error ? error.message : fallback))
  )
  return true
}
