import {
  parseRheaSwapTransactionBinding,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import { getSafeRheaSwapRuntimeErrorMessage } from '@/services/clients/crosschain-dex/error'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { AccountNetworksCoordinator } from '../wallet/account-networks'
import { readBackgroundRheaSwapCatalog } from './rhea-swap'
import type { RheaSwapService } from '@/services/swap/providers/rhea/background/service'
import type { RheaSwapNearCoordinator } from '@/services/swap/providers/rhea/background/near'
import type { RheaSwapSolanaCoordinator } from '@/services/swap/providers/rhea/background/solana'
import type { RheaSwapEvmSignatureCoordinator } from '@/services/swap/providers/rhea/background/evm-signature'
import { accountContextTransition } from '../wallet/account-context-transition'
import { quoteAccountSwap } from '../wallet/swap-quote'

interface SwapQuoteHandleMessage {
  readonly quoteHandle: string
  readonly executionMode?: 'main' | 'private'
}

interface SwapBindingMessage extends SwapQuoteHandleMessage {
  readonly binding: unknown
}

interface SwapConfirmationMessage extends SwapQuoteHandleMessage {
  readonly payloadFingerprint: string
}

interface SwapNearFeeMessage extends SwapQuoteHandleMessage {
  readonly sender: string
}

type SwapQuoteMessage = Pick<
  Parameters<typeof quoteAccountSwap>[0],
  'request' | 'purpose' | 'zcashFundingSource'
>

interface SwapRuntime {
  readonly service: RheaSwapService | null
  readonly evm: RheaSwapEvmSignatureCoordinator | null
  readonly near: RheaSwapNearCoordinator | null
  readonly solana: RheaSwapSolanaCoordinator | null
  readCatalog: AccountNetworksCoordinator['readCatalog']
  verifyQuote(
    handle: string,
    mode?: 'main' | 'private',
    binding?: RheaSwapTransactionBinding
  ): Promise<unknown>
}

export function createSwapHandlers(runtime: SwapRuntime) {
  const { service, evm } = runtime
  const onAccount = <T>(operation: () => Promise<T>) =>
    accountContextTransition.runActiveOperation(operation)
  return {
    GET_RHEA_SWAP_TOKENS: route((message: Parameters<typeof readBackgroundRheaSwapCatalog>[0]) =>
      readBackgroundRheaSwapCatalog({
        direction: message.direction,
        tokenListChainIds: message.tokenListChainIds,
        refresh: message.refresh === true
      })
    ),
    QUOTE_RHEA_SWAP: route((message: SwapQuoteMessage, availableService) =>
      quoteAccountSwap({
        request: message.request,
        purpose: message.purpose,
        zcashFundingSource: message.zcashFundingSource,
        readCatalog: runtime.readCatalog,
        transition: accountContextTransition,
        service: availableService
      })
    ),
    PREPARE_RHEA_SWAP: route((message: SwapQuoteHandleMessage, availableService) =>
      scoped(message, handle => availableService.prepare(handle))
    ),
    SELECT_RHEA_SWAP_ROUTE: route(
      (message: SwapQuoteHandleMessage & { readonly routeIndex: number }, availableService) =>
        scoped(message, handle => availableService.selectRoute(handle, message.routeIndex))
    ),
    GET_RHEA_SWAP_EVM_PLAN: route((message: SwapQuoteHandleMessage, availableService) =>
      scoped(message, handle => availableService.readEvmTransactionPlan(handle))
    ),
    GET_RHEA_SWAP_EVM_SIGNATURE_PLAN: route((message: SwapQuoteHandleMessage, availableService) =>
      scoped(message, handle => availableService.readEvmSignaturePlan(handle))
    ),
    PREPARE_RHEA_SWAP_EVM_SIGNATURE: route((message: SwapBindingMessage, _service, signature) =>
      scoped(
        message,
        handle => signature.prepare(handle, message.binding, message.executionMode),
        parseRheaSwapTransactionBinding(message.binding)
      )
    ),
    CONFIRM_RHEA_SWAP_EVM_SIGNATURE: route(
      (message: SwapConfirmationMessage, _service, signature) =>
        scoped(message, handle => signature.confirm(handle, message.payloadFingerprint))
    ),
    CANCEL_RHEA_SWAP_EVM_SIGNATURE: route(
      (message: SwapQuoteHandleMessage, _service, signature) =>
        onAccount(() => signature.cancel(message.quoteHandle)),
      'success'
    ),
    PREPARE_RHEA_SWAP_SOLANA: route((message: SwapBindingMessage) =>
      withChain(runtime.solana, 'Solana', coordinator =>
        coordinator.prepare(message.quoteHandle, message.binding)
      )
    ),
    CONFIRM_RHEA_SWAP_SOLANA: route((message: SwapConfirmationMessage) =>
      withChain(runtime.solana, 'Solana', coordinator =>
        coordinator.confirm(message.quoteHandle, message.payloadFingerprint)
      )
    ),
    CANCEL_RHEA_SWAP_SOLANA: route(
      (message: SwapQuoteHandleMessage) =>
        withChain(runtime.solana, 'Solana', coordinator => coordinator.cancel(message.quoteHandle)),
      'success'
    ),
    PREPARE_RHEA_SWAP_NEAR: route((message: SwapBindingMessage) =>
      withChain(runtime.near, 'NEAR', coordinator =>
        coordinator.prepare(message.quoteHandle, message.binding)
      )
    ),
    CONFIRM_RHEA_SWAP_NEAR: route((message: SwapConfirmationMessage) =>
      withChain(runtime.near, 'NEAR', coordinator =>
        coordinator.confirm(message.quoteHandle, message.payloadFingerprint)
      )
    ),
    CANCEL_RHEA_SWAP_NEAR: route(
      (message: SwapQuoteHandleMessage) =>
        withChain(runtime.near, 'NEAR', coordinator => coordinator.cancel(message.quoteHandle)),
      'success'
    ),
    READ_RHEA_SWAP_NEAR_NATIVE_HOLD: route((message: SwapNearFeeMessage) =>
      withChain(runtime.near, 'NEAR', async coordinator => ({
        holdRaw: await coordinator.readNearDirectNativeHold(message.quoteHandle, message.sender)
      }))
    ),
    READ_RHEA_SWAP_NEAR_NETWORK_FEE: route((message: SwapNearFeeMessage) =>
      withChain(runtime.near, 'NEAR', async coordinator => ({
        networkFeeRaw: await coordinator.readNearDirectNetworkFee(
          message.quoteHandle,
          message.sender
        )
      }))
    ),
    RECORD_RHEA_SWAP_SUBMISSION: route(
      (message: SwapQuoteHandleMessage & { readonly sourceHash: string }, availableService) =>
        availableService.recordTransactionSubmission(message.quoteHandle, message.sourceHash)
    ),
    REPORT_RHEA_SWAP_SUBMISSION: route((message: SwapQuoteHandleMessage, availableService) =>
      availableService.reportSubmission(message.quoteHandle)
    ),
    GET_RHEA_SWAP_ORDER_STATUS: route((message: SwapQuoteHandleMessage, availableService) =>
      availableService.getOrderStatus(message.quoteHandle)
    ),
    DISCARD_RHEA_SWAP: route(
      (message: SwapQuoteHandleMessage, availableService) =>
        availableService.discard(message.quoteHandle),
      'success'
    )
  } satisfies MessageHandlers

  function scoped<T>(
    message: SwapQuoteHandleMessage,
    action: (handle: string) => Promise<T>,
    binding?: RheaSwapTransactionBinding
  ) {
    const { quoteHandle } = message
    return onAccount(async () => {
      await runtime.verifyQuote(quoteHandle, message.executionMode, binding)
      return action(quoteHandle)
    })
  }
  function withChain<T, R>(
    coordinator: T | null,
    chain: 'Solana' | 'NEAR',
    operation: (coordinator: T) => Promise<R>
  ) {
    if (!coordinator) throw new Error(`RHEA Swap ${chain} execution is unavailable in this build`)
    return onAccount(() => operation(coordinator))
  }
  function route<Payload>(
    operation: (
      message: Payload,
      availableService: RheaSwapService,
      signature: RheaSwapEvmSignatureCoordinator
    ) => Promise<unknown>,
    reply: 'result' | 'success' = 'result'
  ): MessageHandler<Payload & { readonly type: string }> {
    return (message, _sender, sendResponse) => {
      if (!service || !evm) {
        sendResponse({ error: 'RHEA Swap is unavailable in this build or network' })
        return true
      }
      const dispatch = async () => {
        const result = await operation(message, service, evm)
        return reply === 'success' ? { success: true } : { result }
      }
      void dispatch().then(sendResponse, error => {
        const errorMessage = getSafeRheaSwapRuntimeErrorMessage(error)
        console.error('[RHEA Swap] Request failed', {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage
        })
        sendResponse({ error: errorMessage })
      })
      return true
    }
  }
}
