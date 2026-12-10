import type { AccountContextPorts, AccountNetworksCatalog } from '@/ports/runtime/account-context'
import type { SwapEvmTransferRouter } from '@/ports/runtime/evm-transfer'
import type { ConfidentialFundingCoordinator } from '@/services/shield/providers/near-confidential/background/coordinator'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { isNearIncognitoQuoteSender } from '@/core/chains/near/near-incognito-move'
import { parseAssetId } from '@/core/chains/registry'
import { parseRheaSwapTransactionBinding, parseTransactionId } from '@/core/transactions/domain'
import { isNoirPublicConfidentialTransferReferral } from '@/services/clients/near-intents/validate'
import { logger } from '@/lib/logger'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { quoteBestSwap } from '@/services/swap/quote/runtime'
import {
  isCombinedEvmSwapMessageType,
  isRheaSwapMessageType,
  isRheaSwapMonitorMessageType,
  isSwapApprovalContinuationMessageType,
  isSwapCatalogMessageType,
  isSwapSessionMessageType,
  isSwapTrustedMessageType
} from '@/services/swap/messages'
import { getSafeRheaSwapRuntimeErrorMessage } from '@/services/clients/crosschain/error'
import type { RheaSwapEvmSignatureCoordinator } from '@/services/swap/providers/rhea/background/evm-signature'
import { readBackgroundRheaSwapCatalog } from '@/services/swap/providers/rhea/background/factory'
import type { RheaSwapNearCoordinator } from '@/services/swap/providers/rhea/background/near'
import type { RheaSwapService } from '@/services/swap/providers/rhea/background/service'
import type { RheaSwapSolanaCoordinator } from '@/services/swap/providers/rhea/background/solana'
import type { RheaSwapTransactionMonitor } from '@/services/swap/providers/rhea/background/transaction-monitor'
import {
  assertPrivateQuoteRoute,
  parseRheaSwapQuoteRequest,
  toRheaSwapProtocolRequest,
  type PrivateQuotePurpose
} from '@/services/swap/providers/rhea/model'
import type { Network } from '@/types/wallet'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import type { BackgroundSwapService } from './service'
import { CombinedEvmSwap, CombinedEvmSwapReviewError } from './combined-evm-swap'
import { backgroundSwapTokenCatalog } from './token-catalog'
import {
  clearSwapApprovalContinuation,
  continueSwapAfterApproval,
  readSwapApprovalContinuation,
  saveSwapApprovalContinuation
} from './approval-continuation'

type SwapRuntimeMessage = { readonly type: string; readonly [key: string]: any }

export interface SwapMessageDeps {
  readonly rheaSwapService: RheaSwapService | null
  readonly rheaSwapEvmSignatureCoordinator: RheaSwapEvmSignatureCoordinator | null
  readonly getSolanaCoordinator: () => RheaSwapSolanaCoordinator | null
  readonly getNearCoordinator: () => RheaSwapNearCoordinator | null
  readonly requireCurrentPrivateSwapQuote: BackgroundSwapService['requireCurrentPrivateSwapQuote']
  readonly combinedEvmSwap: CombinedEvmSwap
  readonly getEvmTransferRouter: () => SwapEvmTransferRouter | null
  readonly runActiveOperation: AccountContextPorts['runActiveOperation']
  readonly mapEvmWalletRuntimeError: (
    error: unknown,
    operation?: string
  ) => { readonly code: string }
  readonly readAccountCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly getConfidentialFundingCoordinator: () => ConfidentialFundingCoordinator | null
  readonly runtimeNetworkReady: Promise<Network>
  readonly multichainStartupReady: Promise<unknown>
  readonly getMultichainRuntimeReady: () => Promise<unknown>
  readonly refreshNearIntentsProtocolAssets: (force?: boolean) => Promise<void>
  readonly getNearIntentsProtocolCatalogKey: () => string
  readonly rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
}

/**
 * Session messages are handled before the trusted schema parse. Trusted swap
 * messages run only after that parse, matching the previous listener order.
 */
export function routeSwapServiceMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: SwapMessageDeps,
  stage: 'session' | 'trusted'
): boolean {
  if (typeof message.type !== 'string') return false
  const swapMessage = message as SwapRuntimeMessage
  if (stage === 'session') {
    if (!isSwapSessionMessageType(swapMessage.type)) return false
    return routeSwapSessionMessage(swapMessage, sender, sendResponse, deps)
  }
  if (!isSwapTrustedMessageType(swapMessage.type)) return false
  return routeTrustedSwapMessage(swapMessage, sender, sendResponse, deps)
}

function routeSwapSessionMessage(
  runtimeMessage: SwapRuntimeMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: SwapMessageDeps
): boolean {
  if (isCombinedEvmSwapMessageType(runtimeMessage.type)) {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
      sendResponse({ error: 'Unauthorized Swap sender' })
      return true
    }
    void deps.multichainStartupReady
      .then(() => deps.getMultichainRuntimeReady())
      .then(() =>
        runtimeMessage.type === 'START_COMBINED_EVM_SWAP'
          ? deps.combinedEvmSwap.start(runtimeMessage.input)
          : deps.combinedEvmSwap.get(parseTransactionId(runtimeMessage.transactionId))
      )
      .then(
        result => sendResponse({ result }),
        error => {
          if (runtimeMessage.type === 'START_COMBINED_EVM_SWAP') {
            const reason =
              error instanceof CombinedEvmSwapReviewError
                ? error.reason
                : deps.mapEvmWalletRuntimeError(error).code
            logger.warn(`[Swap] ${runtimeMessage.type} failed (${reason})`)
          }
          sendResponse({ error: 'Swap review is unavailable. Review the Swap again.' })
        }
      )
    return true
  }

  if (isSwapApprovalContinuationMessageType(runtimeMessage.type)) {
    const type = runtimeMessage.type
    const canRead = getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
    if (!canRead) {
      sendResponse({ error: 'Unauthorized Swap continuation sender' })
      return true
    }
    void (async () => {
      const readActive = async () => {
        await rehydrateWalletStore()
        const state = useWalletStore.getState()
        const catalog = await deps.readAccountCatalog()
        const account = catalog?.accounts.find(candidate => candidate.active)
        return {
          network: state.currentNetwork,
          walletId: account?.walletId ?? null,
          accountId: account?.accountId ?? null
        }
      }
      if (type === 'SAVE_SWAP_APPROVAL_CONTINUATION') {
        const evmTransferRouter = deps.getEvmTransferRouter()
        if (!evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return saveSwapApprovalContinuation(runtimeMessage.input, evmTransferRouter, readActive)
      }
      if (typeof runtimeMessage.transactionId !== 'string')
        throw new Error('Invalid transaction ID')
      if (type === 'GET_SWAP_APPROVAL_CONTINUATION')
        return readSwapApprovalContinuation(runtimeMessage.transactionId, readActive)
      if (type === 'CONTINUE_SWAP_AFTER_APPROVAL') {
        const evmTransferRouter = deps.getEvmTransferRouter()
        if (!evmTransferRouter) throw new Error('EVM transfer is unavailable')
        return continueSwapAfterApproval(
          runtimeMessage.transactionId,
          evmTransferRouter,
          readActive,
          async record => {
            const quoteHandle = record.quoteHandle
            const quoteRequestKey = record.quoteRequestKey
            const service = deps.rheaSwapService
            if (!quoteHandle || !quoteRequestKey || !service) return null
            return deps.runActiveOperation(async () => {
              try {
                await deps.requireCurrentPrivateSwapQuote(quoteHandle, record.sourceMode)
                const { request, scope } = await service.readQuoteSecurityContext(quoteHandle)
                const requestKey: unknown = JSON.parse(quoteRequestKey)
                if (
                  !Array.isArray(requestKey) ||
                  requestKey.length !== 4 ||
                  requestKey[0] !== record.sourceAssetId ||
                  requestKey[1] !== record.destinationAssetId ||
                  JSON.stringify(
                    toRheaSwapProtocolRequest(
                      parseRheaSwapQuoteRequest(requestKey[3]),
                      isNoirPublicConfidentialTransferReferral(request.extensions?.referral)
                        ? scope?.purpose
                        : undefined
                    )
                  ) !== JSON.stringify(request)
                )
                  return null
                const source = parseAssetId(record.sourceAssetId)
                if (
                  typeof request.tokenIn.decimals !== 'number' ||
                  request.fromChain !== record.chainId.slice('eip155:'.length) ||
                  request.sender.toLowerCase() !== record.owner.toLowerCase() ||
                  request.recipient?.toLowerCase() !== record.recipientAddress.toLowerCase() ||
                  request.tokenIn.address.toLowerCase() !== record.token.toLowerCase() ||
                  request.amountIn !==
                    parseDisplayUnitAmount(record.amountIn, request.tokenIn.decimals) ||
                  source.chainId !== record.chainId ||
                  source.namespace !== 'erc20' ||
                  source.reference.toLowerCase() !== record.token.toLowerCase()
                )
                  return null
                let approval
                try {
                  approval = (await service.readEvmTransactionPlan(quoteHandle)).approval
                } catch {
                  approval = (await service.readEvmSignaturePlan(quoteHandle)).approval
                }
                if (
                  !approval ||
                  approval.transaction.to.toLowerCase() !== record.token.toLowerCase() ||
                  approval.spender.toLowerCase() !== record.spender.toLowerCase() ||
                  approval.amountRaw !== record.amountRaw
                )
                  return null
                return service.readQuoteView(quoteHandle)
              } catch {
                return null
              }
            })
          }
        )
      }
      await clearSwapApprovalContinuation(runtimeMessage.transactionId)
      return true
    })()
      .then(result => sendResponse({ result }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Swap continuation failed'
        })
      )
    return true
  }
  return false
}

function routeTrustedSwapMessage(
  message: SwapRuntimeMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: SwapMessageDeps
): boolean {
  if (isSwapCatalogMessageType(message.type)) {
    void backgroundSwapTokenCatalog
      .read()
      .then(tokens => {
        sendResponse({ result: tokens })
        if (!deps.getNearIntentsProtocolCatalogKey())
          void deps.refreshNearIntentsProtocolAssets().catch(() => {})
      })
      .catch(() =>
        sendResponse({ error: 'Token list is temporarily unavailable. Please try again shortly.' })
      )
    return true
  }

  if (isRheaSwapMonitorMessageType(message.type)) {
    if (!deps.rheaSwapTransactionMonitor) {
      sendResponse({ success: false, error: 'RHEA Swap monitor is unavailable' })
      return true
    }
    deps.rheaSwapTransactionMonitor
      .add(message.transaction)
      .then(() => sendResponse({ success: true }))
      .catch(error =>
        sendResponse({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to start RHEA Swap monitor'
        })
      )
    return true
  }

  if (!isRheaSwapMessageType(message.type)) return false
  const rheaSwapService = deps.rheaSwapService
  const rheaSwapEvmSignatureCoordinator = deps.rheaSwapEvmSignatureCoordinator
  if (!rheaSwapService || !rheaSwapEvmSignatureCoordinator) {
    sendResponse({ error: 'RHEA Swap is unavailable in this build or network' })
    return true
  }
  const solanaCoordinator = deps.getSolanaCoordinator()
  const nearCoordinator = deps.getNearCoordinator()
  if (
    (message.type === 'PREPARE_RHEA_SWAP_SOLANA' ||
      message.type === 'CONFIRM_RHEA_SWAP_SOLANA' ||
      message.type === 'CANCEL_RHEA_SWAP_SOLANA') &&
    !solanaCoordinator
  ) {
    sendResponse({ error: 'RHEA Swap Solana execution is unavailable in this build' })
    return true
  }
  if (
    (message.type === 'PREPARE_RHEA_SWAP_NEAR' ||
      message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD' ||
      message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE' ||
      message.type === 'CONFIRM_RHEA_SWAP_NEAR' ||
      message.type === 'CANCEL_RHEA_SWAP_NEAR') &&
    !nearCoordinator
  ) {
    sendResponse({ error: 'RHEA Swap NEAR execution is unavailable in this build' })
    return true
  }
  const runScopedSwap = <T>(
    quoteHandle: string,
    action: () => Promise<T>,
    executionMode?: 'main' | 'private',
    binding?: Parameters<SwapMessageDeps['requireCurrentPrivateSwapQuote']>[2]
  ): Promise<T> =>
    deps.runActiveOperation(async () => {
      await deps.requireCurrentPrivateSwapQuote(quoteHandle, executionMode, binding)
      return action()
    })
  const quoteRheaSwap = async (
    requestValue: unknown,
    purposeValue: unknown,
    zcashFundingSourceValue: unknown
  ) => {
    const request = parseRheaSwapQuoteRequest(requestValue)
    const catalog = await deps.readAccountCatalog()
    if (!catalog && /^[1-9]\d*$/.test(request.fromChain)) {
      throw new Error('Wallet accounts are unavailable')
    }
    const account = catalog?.accounts.find(candidate => candidate.active)
    const privateSender =
      catalog &&
      resolveEvmAddressRole(request.sender, `eip155:${request.fromChain}`, catalog.accounts) ===
        'confidential'
    const nearPrivateSender = isNearIncognitoQuoteSender(request, account ?? null)
    const purpose = purposeValue as PrivateQuotePurpose | undefined
    const requestedZcashFundingSource = zcashFundingSourceValue
    if (
      requestedZcashFundingSource !== undefined &&
      ((purpose !== 'wallet-swap' && purpose !== 'private-swap') ||
        request.fromChain !== 'zcash' ||
        (requestedZcashFundingSource !== 'transparent' &&
          requestedZcashFundingSource !== 'shielded') ||
        (purpose === 'private-swap' && requestedZcashFundingSource !== 'shielded'))
    ) {
      throw new Error('Swap funding source is invalid.')
    }
    if (
      purpose === 'wallet-swap' ||
      purpose === 'public-cross-chain-send' ||
      purpose === 'confidential-funding' ||
      purpose === 'public-private-move'
    ) {
      if (privateSender || nearPrivateSender) throw new Error('Swap source mode changed.')
      const scope = {
        walletId: account?.walletId ?? '',
        accountId: account?.accountId ?? '',
        purpose,
        ...(purpose === 'wallet-swap' && request.fromChain === 'zcash'
          ? {
              zcashFundingSource:
                requestedZcashFundingSource === 'shielded'
                  ? ('shielded' as const)
                  : ('transparent' as const)
            }
          : {})
      }
      assertPrivateQuoteRoute(request, account ?? null, purpose, scope)
      return rheaSwapService.quote(request, undefined, scope)
    }
    if (purpose === 'public-private-send') {
      if (privateSender) throw new Error('Public Confidential Send requires Public funds.')
      assertPrivateQuoteRoute(request, account ?? null, purpose)
      return rheaSwapService.quote(request, undefined, {
        walletId: account!.walletId,
        accountId: account!.accountId,
        purpose
      })
    }
    if (!purpose) throw new Error('Swap quote requires a reviewed route.')
    const privateZcashSource = purpose === 'private-swap' && request.fromChain === 'zcash'
    if (!privateSender && !privateZcashSource && !nearPrivateSender) {
      throw new Error('Private quote needs a reviewed route.')
    }
    const scope = {
      walletId: account?.walletId ?? '',
      accountId: account?.accountId ?? '',
      purpose,
      ...(privateZcashSource ? { zcashFundingSource: 'shielded' as const } : {})
    }
    assertPrivateQuoteRoute(request, account ?? null, purpose, scope)
    return rheaSwapService.quote(request, undefined, scope)
  }
  const operation =
    message.type === 'GET_RHEA_SWAP_TOKENS'
      ? readBackgroundRheaSwapCatalog({
          direction: message.direction as 'from' | 'cross-chain-to',
          tokenListChainIds: message.tokenListChainIds as readonly number[],
          refresh: message.refresh === true
        })
      : message.type === 'QUOTE_RHEA_SWAP'
        ? deps.runActiveOperation(() =>
            quoteRheaSwap(message.request, message.purpose, message.zcashFundingSource)
          )
        : message.type === 'QUOTE_BEST_SWAP'
          ? deps.runActiveOperation(async () => {
              const wallet = useWalletStore.getState()
              return quoteBestSwap({
                message,
                network: await deps.runtimeNetworkReady,
                activeAccount:
                  wallet.currentWalletId && wallet.currentAccountId
                    ? { walletId: wallet.currentWalletId, accountId: wallet.currentAccountId }
                    : null,
                quoteRhea: quoteRheaSwap,
                discardRhea: quoteHandle => rheaSwapService.discard(quoteHandle),
                nativeNearIntents: deps.getConfidentialFundingCoordinator()
              })
            })
          : message.type === 'PREPARE_RHEA_SWAP'
            ? runScopedSwap(message.quoteHandle as string, () =>
                rheaSwapService.prepare(message.quoteHandle as string)
              )
            : message.type === 'GET_RHEA_SWAP_EVM_PLAN'
              ? runScopedSwap(message.quoteHandle as string, () =>
                  rheaSwapService.readEvmTransactionPlan(message.quoteHandle as string)
                )
              : message.type === 'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN'
                ? runScopedSwap(message.quoteHandle as string, () =>
                    rheaSwapEvmSignatureCoordinator.readPlan(message.quoteHandle as string)
                  )
                : message.type === 'PREPARE_RHEA_SWAP_EVM_SIGNATURE'
                  ? runScopedSwap(
                      message.quoteHandle as string,
                      () =>
                        rheaSwapEvmSignatureCoordinator.prepare(
                          message.quoteHandle as string,
                          message.binding,
                          message.executionMode
                        ),
                      message.executionMode as 'main' | 'private' | undefined,
                      parseRheaSwapTransactionBinding(message.binding)
                    )
                  : message.type === 'CONFIRM_RHEA_SWAP_EVM_SIGNATURE'
                    ? runScopedSwap(message.quoteHandle as string, () =>
                        rheaSwapEvmSignatureCoordinator.confirm(
                          message.quoteHandle as string,
                          message.payloadFingerprint as string
                        )
                      )
                    : message.type === 'CANCEL_RHEA_SWAP_EVM_SIGNATURE'
                      ? deps
                          .runActiveOperation(() =>
                            rheaSwapEvmSignatureCoordinator.cancel(message.quoteHandle as string)
                          )
                          .then(() => Object.freeze({ success: true }))
                      : message.type === 'PREPARE_RHEA_SWAP_SOLANA'
                        ? deps.runActiveOperation(() =>
                            solanaCoordinator
                              ? solanaCoordinator.prepare(
                                  message.quoteHandle as string,
                                  message.binding
                                )
                              : Promise.reject(
                                  new Error('RHEA Swap Solana execution is unavailable')
                                )
                          )
                        : message.type === 'CONFIRM_RHEA_SWAP_SOLANA'
                          ? deps.runActiveOperation(() =>
                              solanaCoordinator
                                ? solanaCoordinator.confirm(
                                    message.quoteHandle as string,
                                    message.payloadFingerprint as string
                                  )
                                : Promise.reject(
                                    new Error('RHEA Swap Solana execution is unavailable')
                                  )
                            )
                          : message.type === 'CANCEL_RHEA_SWAP_SOLANA'
                            ? deps
                                .runActiveOperation(() =>
                                  solanaCoordinator
                                    ? solanaCoordinator.cancel(message.quoteHandle as string)
                                    : Promise.reject(
                                        new Error('RHEA Swap Solana execution is unavailable')
                                      )
                                )
                                .then(() => Object.freeze({ success: true }))
                            : message.type === 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD'
                              ? deps.runActiveOperation(async () => {
                                  if (!nearCoordinator) {
                                    throw new Error('RHEA Swap NEAR execution is unavailable')
                                  }
                                  const holdRaw = await nearCoordinator.readNearDirectNativeHold(
                                    message.quoteHandle as string,
                                    message.sender as string
                                  )
                                  return Object.freeze({ holdRaw })
                                })
                              : message.type === 'READ_RHEA_SWAP_NEAR_NETWORK_FEE'
                                ? deps.runActiveOperation(async () => {
                                    if (!nearCoordinator) {
                                      throw new Error('RHEA Swap NEAR execution is unavailable')
                                    }
                                    const networkFeeRaw =
                                      await nearCoordinator.readNearDirectNetworkFee(
                                        message.quoteHandle as string,
                                        message.sender as string
                                      )
                                    return Object.freeze({ networkFeeRaw })
                                  })
                                : message.type === 'PREPARE_RHEA_SWAP_NEAR'
                                  ? deps.runActiveOperation(() =>
                                      nearCoordinator
                                        ? nearCoordinator.prepare(
                                            message.quoteHandle as string,
                                            message.binding
                                          )
                                        : Promise.reject(
                                            new Error('RHEA Swap NEAR execution is unavailable')
                                          )
                                    )
                                  : message.type === 'CONFIRM_RHEA_SWAP_NEAR'
                                    ? deps.runActiveOperation(() =>
                                        nearCoordinator
                                          ? nearCoordinator.confirm(
                                              message.quoteHandle as string,
                                              message.payloadFingerprint as string
                                            )
                                          : Promise.reject(
                                              new Error('RHEA Swap NEAR execution is unavailable')
                                            )
                                      )
                                    : message.type === 'CANCEL_RHEA_SWAP_NEAR'
                                      ? deps
                                          .runActiveOperation(() =>
                                            nearCoordinator
                                              ? nearCoordinator.cancel(
                                                  message.quoteHandle as string
                                                )
                                              : Promise.reject(
                                                  new Error(
                                                    'RHEA Swap NEAR execution is unavailable'
                                                  )
                                                )
                                          )
                                          .then(() => Object.freeze({ success: true }))
                                      : message.type === 'RECORD_RHEA_SWAP_SUBMISSION'
                                        ? rheaSwapService.recordTransactionSubmission(
                                            message.quoteHandle as string,
                                            message.sourceHash as string
                                          )
                                        : message.type === 'REPORT_RHEA_SWAP_SUBMISSION'
                                          ? rheaSwapService.reportSubmission(
                                              message.quoteHandle as string
                                            )
                                          : message.type === 'GET_RHEA_SWAP_ORDER_STATUS'
                                            ? rheaSwapService.getOrderStatus(
                                                message.quoteHandle as string
                                              )
                                            : message.type === 'SELECT_RHEA_SWAP_ROUTE'
                                              ? runScopedSwap(message.quoteHandle as string, () =>
                                                  rheaSwapService.selectRoute(
                                                    message.quoteHandle as string,
                                                    message.routeIndex as number
                                                  )
                                                )
                                              : rheaSwapService.discard(
                                                  message.quoteHandle as string
                                                )
  void operation
    .then(result => {
      sendResponse(
        message.type === 'DISCARD_RHEA_SWAP' ||
          message.type === 'CANCEL_RHEA_SWAP_EVM_SIGNATURE' ||
          message.type === 'CANCEL_RHEA_SWAP_SOLANA' ||
          message.type === 'CANCEL_RHEA_SWAP_NEAR'
          ? { success: true }
          : { result }
      )
    })
    .catch(error => {
      const safeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
      console.error('[RHEA Swap] Request failed', {
        operation: message.type,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorMessage: safeMessage
      })
      sendResponse({ error: safeMessage })
    })
  return true
}
