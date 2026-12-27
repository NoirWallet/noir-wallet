import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { refreshIntentsProtocolAssets } from '../../bootstrap/multichain-runtime'
import {
  requireCurrentPrivateSwapQuote,
  resolvePrivateWithdrawViewer
} from '../../swap/swap-runtime'
import { evmFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import {
  saveSwapApprovalContinuation,
  readSwapApprovalContinuation,
  continueSwapAfterApproval,
  clearSwapApprovalContinuation
} from '../../swap/swap-approval-continuation'
import type { SwapApprovalContinuation } from '@/core/swap/swap-approval-types'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { isNoirPublicConfidentialTransferReferral } from '@/config/intents'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { transactionMonitor } from '../../transactions/transaction-monitor'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '../../wallet/credential-session'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import {
  createOmniWalletContext,
  readBackgroundRheaSwapCatalog,
  rheaOrderStatusAuthorization
} from '../../swap/rhea/rhea-swap'
import {
  getSafeRheaSwapRuntimeErrorMessage,
  RheaSwapHttpError
} from '@/services/swap/rhea/rhea-swap-error'
import { parseOmniAccountAction } from '@/services/swap/rhea/rhea-swap-runtime'
import { resolveMcaWallet } from '@/services/swap/rhea/rhea-swap-protocol'
import { omniReceiptStore } from '../../swap/rhea/rhea-swap-pending-store'
import { isNearIncognitoQuoteSender } from '@/core/chains/near/near-incognito-move'
import {
  assertPrivateQuoteRoute,
  isPrivateQuotePurpose,
  parseRheaSwapQuoteRequest,
  resolveNewRheaQuoteFundingSource,
  toRheaSwapProtocolRequest,
  type RheaSwapQuoteScope
} from '@/services/swap/rhea/rhea-swap-model'
import {
  parseRheaSwapTransactionBinding,
  parseTransactionId,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import { parseAssetId } from '@/core/chains/registry'
import {
  createConfiguredEvmRpcClient,
  evmStationEstimateOverrideBalance,
  isEvmStateOverrideUnsupported
} from '@/infrastructure/chains/evm'
import { hasBackgroundEvmTransferCapability } from '../../chains/evm/evm-transfer'
import { getErrorCause } from '@/lib/errors'
import { readNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'
import { withFetchBatchTimeout } from '@/lib/fetch'
import { accountContextTransition } from '../../account/account-context-transition'
import { runWithSigningHost } from '../../hardware/signing-host'
import { backgroundSwapTokenCatalog } from '../../swap/swap-token-catalog'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

function respondWithCombinedEvmSwap(
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
  operation: () => Promise<unknown>
) {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized Swap sender' })
    return
  }
  void backgroundServices.multichainStartupReady
    .then(() => backgroundState.multichainRuntimeReady)
    .then(operation)
    .then(
      result => sendResponse({ result }),
      error => {
        console.error(error)
        sendResponse({ error: 'Swap review is unavailable. Review the Swap again.' })
      }
    )
}

const handleStartCombinedEvmSwap: RuntimeHandler = (message, sender, sendResponse) => {
  respondWithCombinedEvmSwap(sender, sendResponse, () =>
    backgroundServices.combinedEvmSwap.start(message.input)
  )
  return true
}

const handleGetCombinedEvmSwap: RuntimeHandler = (message, sender, sendResponse) => {
  respondWithCombinedEvmSwap(sender, sendResponse, () =>
    backgroundServices.combinedEvmSwap.get(parseTransactionId(message.transactionId))
  )
  return true
}

async function readActiveSwapContinuationScope() {
  await rehydrateWalletStore()
  const state = useWalletStore.getState()
  const catalog = await backgroundState.accountNetworksCoordinator.readCatalog()
  const account = catalog?.accounts.find(candidate => candidate.active)
  return {
    network: state.currentNetwork,
    walletId: account?.walletId ?? null,
    accountId: account?.accountId ?? null
  }
}

function respondWithSwapContinuation(
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
  operation: () => Promise<unknown>
) {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized Swap continuation sender' })
    return true
  }
  void operation()
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.error(error)
      sendResponse({
        error: error instanceof Error ? error.message : 'Swap continuation failed'
      })
    })
  return true
}

async function readContinuedSwapQuote(record: SwapApprovalContinuation) {
  const quoteHandle = record.quoteHandle
  const quoteRequestKey = record.quoteRequestKey
  const service = backgroundServices.rheaSwapSessions
  if (!quoteHandle || !quoteRequestKey || !service) return null
  return accountContextTransition.runActiveOperation(async () => {
    try {
      await requireCurrentPrivateSwapQuote(quoteHandle, record.sourceMode)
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
        request.amountIn !== parseDisplayUnitAmount(record.amountIn, request.tokenIn.decimals) ||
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

const handleSaveSwapApprovalContinuation: RuntimeHandler = (message, sender, sendResponse) =>
  respondWithSwapContinuation(sender, sendResponse, async () => {
    if (!backgroundState.evmTransferRouter) throw new Error('EVM transfer is unavailable')
    return saveSwapApprovalContinuation(
      message.input,
      backgroundState.evmTransferRouter,
      readActiveSwapContinuationScope
    )
  })

const handleGetSwapApprovalContinuation: RuntimeHandler = (message, sender, sendResponse) =>
  respondWithSwapContinuation(sender, sendResponse, async () => {
    if (typeof message.transactionId !== 'string') throw new Error('Invalid transaction ID')
    return readSwapApprovalContinuation(message.transactionId, readActiveSwapContinuationScope)
  })

const handleContinueSwapAfterApproval: RuntimeHandler = (message, sender, sendResponse) =>
  respondWithSwapContinuation(sender, sendResponse, async () => {
    if (typeof message.transactionId !== 'string') throw new Error('Invalid transaction ID')
    if (!backgroundState.evmTransferRouter) throw new Error('EVM transfer is unavailable')
    return continueSwapAfterApproval(
      message.transactionId,
      backgroundState.evmTransferRouter,
      readActiveSwapContinuationScope,
      readContinuedSwapQuote
    )
  })

const handleClearSwapApprovalContinuation: RuntimeHandler = (message, sender, sendResponse) =>
  respondWithSwapContinuation(sender, sendResponse, async () => {
    if (typeof message.transactionId !== 'string') throw new Error('Invalid transaction ID')
    await clearSwapApprovalContinuation(message.transactionId)
    return true
  })

const handleGetSwapTokenCatalog: RuntimeHandler = (_message, _sender, sendResponse) => {
  void backgroundSwapTokenCatalog
    .read()
    .then(tokens => {
      sendResponse({ result: tokens })
      if (!backgroundState.intentsProtocolCatalogKey)
        void refreshIntentsProtocolAssets().catch(() => {})
    })
    .catch(() =>
      sendResponse({ error: 'Token list is temporarily unavailable. Please try again shortly.' })
    )
  return true
}

async function createOmniTradeWallet(handle: string) {
  if (
    !backgroundServices.rheaSwapSessions ||
    backgroundState.networkRestartRequired ||
    backgroundState.walletLockCleanupPending
  )
    throw new Error('Omni Trade unavailable')
  const epoch = await credentialSession.getUnlockEpoch()
  if (!epoch) throw new Error('Wallet is locked')
  const { request, scope } =
    await backgroundServices.rheaSwapSessions.readQuoteSecurityContext(handle)
  const signer = resolveMcaWallet(request)
  if (scope?.purpose !== 'wallet-swap' || !request.enableOmniTrade || !signer)
    throw new Error('Invalid Omni Trade quote')
  const wallet = await createOmniWalletContext({
    quoteHandle: handle,
    unlockEpoch: epoch,
    walletId: scope.walletId,
    accountId: scope.accountId,
    ...signer,
    assertActive: async () => {
      if (
        backgroundState.networkRestartRequired ||
        backgroundState.walletLockCleanupPending ||
        (await credentialSession.getUnlockEpoch()) !== epoch
      )
        throw new Error('Wallet session changed')
      await requireCurrentPrivateSwapQuote(handle, 'main')
    }
  })
  return { service: backgroundServices.rheaSwapSessions, wallet }
}

function respondWithOmniTrade(
  sendResponse: (response?: unknown) => void,
  operation: Promise<unknown>
) {
  void operation.then(
    result => sendResponse({ result }),
    error => sendResponse({ error: getSafeRheaSwapRuntimeErrorMessage(error) })
  )
}

const handleResolveRheaOmniAccount: RuntimeHandler = (message, _sender, sendResponse) => {
  const handle = message.quoteHandle as string
  respondWithOmniTrade(
    sendResponse,
    accountContextTransition.runActiveOperation(async () => {
      const { service, wallet } = await createOmniTradeWallet(handle)
      return service.resolveOmniTrade(
        handle,
        parseOmniAccountAction(message.action),
        wallet,
        omniReceiptStore
      )
    })
  )
  return true
}

const handleConfirmRheaOmniTrade: RuntimeHandler = (message, _sender, sendResponse) => {
  const handle = message.quoteHandle as string
  respondWithOmniTrade(
    sendResponse,
    accountContextTransition.runActiveOperation(async () => {
      const { service, wallet } = await createOmniTradeWallet(handle)
      return service.confirmOmniTrade(handle, message.payloadFingerprint as string, wallet)
    })
  )
  return true
}

function respondWithRheaOrderAuthorization(
  message: { transactionId?: unknown },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
  interactive: boolean
) {
  const authorize = () =>
    accountContextTransition.runActiveOperation(async () => {
      if (!backgroundServices.rheaSwapTransactionMonitor)
        throw new Error('Swap monitor unavailable')
      return rheaOrderStatusAuthorization(
        message.transactionId as string,
        interactive,
        resolvePrivateWithdrawViewer
      )
    })
  void (interactive ? runWithSigningHost(sender, authorize) : authorize())
    .then(result => {
      sendResponse({ result })
      if (interactive)
        void backgroundServices.rheaSwapTransactionMonitor?.recheckNow().catch(() => {})
    })
    .catch(() => sendResponse({ error: 'Order authorization unavailable' }))
}

const handleGetRheaOrderAuthorization: RuntimeHandler = (message, sender, sendResponse) => {
  respondWithRheaOrderAuthorization(message, sender, sendResponse, false)
  return true
}

const handleAuthorizeRheaOrderStatus: RuntimeHandler = (message, sender, sendResponse) => {
  respondWithRheaOrderAuthorization(message, sender, sendResponse, true)
  return true
}

function requireRheaSwapRuntime(sendResponse: (response?: unknown) => void) {
  if (!backgroundServices.rheaSwapSessions || !backgroundState.swapActions) {
    const error = 'RHEA Swap is unavailable in this build or network'
    console.error(error)
    sendResponse({ error })
    return null
  }
  return {
    rheaSwapSessions: backgroundServices.rheaSwapSessions,
    actions: backgroundState.swapActions,
    swapOrder: backgroundState.swapActions.order
  }
}

function respondWithSwapError(sendResponse: (response?: unknown) => void, error: unknown) {
  const safeMessage = getSafeRheaSwapRuntimeErrorMessage(error)
  if (!(error instanceof RheaSwapHttpError) && !readNearBalanceShortage(safeMessage)) {
    console.error(getErrorCause(error))
  }
  sendResponse({ error: safeMessage })
}

function respondWithSwapResult(
  sendResponse: (response?: unknown) => void,
  operation: Promise<unknown>,
  asSuccess = false
) {
  void operation
    .then(result => {
      sendResponse(asSuccess ? { success: true } : { result })
    })
    .catch(error => respondWithSwapError(sendResponse, error))
}

function runScopedSwap<T>(
  quoteHandle: string,
  action: () => Promise<T>,
  executionMode?: 'main' | 'private',
  binding?: RheaSwapTransactionBinding
): Promise<T> {
  return accountContextTransition.runActiveOperation(async () => {
    await requireCurrentPrivateSwapQuote(quoteHandle, executionMode, binding)
    return action()
  })
}

const handleReadRheaSwapNearNativeHold: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  respondWithSwapResult(
    sendResponse,
    accountContextTransition.runActiveOperation(() => runtime.actions.readEstimate(message))
  )
  return true
}

const handleReadRheaSwapNearNetworkFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  respondWithSwapResult(
    sendResponse,
    accountContextTransition.runActiveOperation(() => runtime.actions.readEstimate(message))
  )
  return true
}

const handleReadNearWrapExchangeSpendable: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  respondWithSwapResult(
    sendResponse,
    accountContextTransition.runActiveOperation(() => runtime.actions.readEstimate(message))
  )
  return true
}

const handleGetRheaSwapTokens: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  respondWithSwapResult(
    sendResponse,
    readBackgroundRheaSwapCatalog({
      direction: message.direction as 'from' | 'cross-chain-to',
      tokenListChainIds: message.tokenListChainIds as readonly number[],
      refresh: message.refresh === true
    })
  )
  return true
}

const handleQuoteRheaSwap: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    accountContextTransition.runActiveOperation(async () => {
      const request = parseRheaSwapQuoteRequest(message.request)
      const catalog = await backgroundState.accountNetworksCoordinator.readCatalog()
      if (!catalog && /^[1-9]\d*$/.test(request.fromChain)) {
        throw new Error('Wallet accounts are unavailable')
      }
      const account = catalog?.accounts.find(candidate => candidate.active)
      const privateSender =
        catalog &&
        resolveEvmAddressRole(request.sender, `eip155:${request.fromChain}`, catalog.accounts) ===
          'confidential'
      const nearPrivateSender = isNearIncognitoQuoteSender(request, account ?? null)
      const requestedPurpose: unknown = message.purpose
      const purpose = isPrivateQuotePurpose(requestedPurpose) ? requestedPurpose : undefined
      const zcashFundingSource = resolveNewRheaQuoteFundingSource(
        request.fromChain,
        purpose,
        message.zcashFundingSource
      )
      if (!purpose) throw new Error('Swap quote requires a reviewed route.')
      if (
        purpose === 'wallet-swap' ||
        purpose === 'public-cross-chain-send' ||
        purpose === 'confidential-funding' ||
        purpose === 'public-private-move'
      ) {
        if (privateSender || nearPrivateSender) throw new Error('Swap source mode changed.')
      } else if (purpose === 'public-private-send') {
        if (privateSender || nearPrivateSender)
          throw new Error('Public Confidential Send requires Public funds.')
      } else if (
        !privateSender &&
        !nearPrivateSender &&
        !(purpose === 'private-swap' && request.fromChain === 'zcash')
      ) {
        throw new Error('Private quote needs a reviewed route.')
      }
      const scope: RheaSwapQuoteScope = {
        walletId: account?.walletId ?? '',
        accountId: account?.accountId ?? '',
        purpose,
        ...(zcashFundingSource === undefined ? {} : { zcashFundingSource })
      }
      assertPrivateQuoteRoute(
        request,
        account ?? null,
        purpose,
        scope,
        backgroundZcashWalletRuntime
      )
      return rheaSwapSessions.quote(
        request,
        undefined,
        scope,
        account?.walletSource.kind !== 'hardware' &&
          (request.fromChain !== 'zcash' || evmFeatureRuntimePolicy.newOperationsEnabled)
      )
    })
  )
  return true
}

const handleSelectRheaSwapRoute: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    runScopedSwap(message.quoteHandle as string, () =>
      rheaSwapSessions.selectRoute(message.quoteHandle as string, message.routeIndex as number)
    )
  )
  return true
}

const handlePrepareRheaSwap: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    runScopedSwap(message.quoteHandle as string, () =>
      rheaSwapSessions.prepare(message.quoteHandle as string)
    )
  )
  return true
}

const handleGetRheaSwapEvmPlan: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    (async () => {
      const quoteHandle = message.quoteHandle as string
      const binding = message.binding ? parseRheaSwapTransactionBinding(message.binding) : undefined
      return runScopedSwap(
        quoteHandle,
        () =>
          binding
            ? rheaSwapSessions.estimateEvmTransactionPlan(
                quoteHandle,
                binding.executionId,
                async ({ transaction, approval }, sender) => {
                  if (
                    !approval ||
                    !evmFeatureRuntimePolicy.newOperationsEnabled ||
                    binding.origin.chainId !== `eip155:${transaction.chainId}` ||
                    binding.sourceTarget.toLowerCase() !== transaction.to.toLowerCase()
                  )
                    return undefined
                  const network = resolveEvmNetworkCatalog(
                    DEFAULT_NETWORK,
                    getActiveChainEndpointSettings()
                  ).find(candidate => candidate.chainId === binding.origin.chainId)
                  if (!network || !hasBackgroundEvmTransferCapability(network)) return undefined
                  const rpc = createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
                  const toCall = ({ to, data, value }: typeof transaction) => ({
                    from: sender,
                    to,
                    data,
                    valueRaw: value
                  })
                  return withFetchBatchTimeout(DEFAULT_REQUEST_TIMEOUT_MS, async signal => {
                    const preceding = toCall(approval.transaction)
                    const swap = toCall(transaction)
                    const nativeBalance = BigInt(await rpc.getNativeBalance(sender, signal))
                    const stateOverride = {
                      address: sender,
                      balanceRaw: evmStationEstimateOverrideBalance(
                        nativeBalance,
                        BigInt(transaction.value)
                      )
                    }
                    try {
                      return await rpc.estimateGasAfterCall(preceding, swap, signal, stateOverride)
                    } catch (error) {
                      if (!isEvmStateOverrideUnsupported(error)) throw error
                      return rpc.estimateGasAfterCall(preceding, swap, signal)
                    }
                  })
                }
              )
            : rheaSwapSessions.readEvmTransactionPlan(quoteHandle),
        message.executionMode as 'main' | 'private' | undefined,
        binding
      )
    })()
  )
  return true
}

const handleGetRheaSwapEvmSignaturePlan: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  respondWithSwapResult(
    sendResponse,
    runScopedSwap(message.quoteHandle as string, () =>
      runtime.swapOrder.readPlan(message.quoteHandle as string)
    )
  )
  return true
}

async function validateSwapExecutionSession(
  actions: NonNullable<typeof backgroundState.swapActions>
) {
  const epoch = await credentialSession.getUnlockEpoch()
  if (
    !epoch ||
    backgroundState.walletLockCleanupPending ||
    backgroundState.networkRestartRequired ||
    actions !== backgroundState.swapActions ||
    epoch !== (await credentialSession.getUnlockEpoch())
  )
    throw new Error('Wallet changed. Review the swap again.')
}

const handlePrepareRheaSwapExecution: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const actions = runtime.actions
  respondWithSwapResult(
    sendResponse,
    (async () => {
      const handle = (message.exchangeId ?? message.quoteHandle) as string
      const mode = (message.executionMode ?? 'main') as 'main' | 'private'
      return accountContextTransition.runActiveOperation(async () => {
        await validateSwapExecutionSession(actions)
        if (message.exchange) return actions.exchange(message.exchange)
        const binding = await requireCurrentPrivateSwapQuote(
          handle,
          mode,
          parseRheaSwapTransactionBinding(message.binding)
        )
        if (!binding) throw new Error('Swap binding is unavailable')
        return actions.prepare(
          handle,
          binding,
          mode,
          message.stationPaysGas === true ? { stationPaysGas: true } : undefined
        )
      })
    })()
  )
  return true
}

const handleConfirmRheaSwapExecution: RuntimeHandler = (message, sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const actions = runtime.actions
  respondWithSwapResult(
    sendResponse,
    (async () => {
      const handle = (message.exchangeId ?? message.quoteHandle) as string
      return runWithSigningHost(sender, () =>
        actions.confirm(handle, message.payloadFingerprint as string, () =>
          accountContextTransition.runActiveOperation(async () => {
            await validateSwapExecutionSession(actions)
            if (!message.exchangeId) await requireCurrentPrivateSwapQuote(handle)
          })
        )
      )
    })()
  )
  return true
}

const handleCancelRheaSwapExecution: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const handle = (message.exchangeId ?? message.quoteHandle) as string
  respondWithSwapResult(sendResponse, Promise.resolve(runtime.actions.cancel(handle)), true)
  return true
}

const handleRecordRheaSwapSubmission: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    rheaSwapSessions.recordTransactionSubmission(
      message.quoteHandle as string,
      message.sourceHash as string
    )
  )
  return true
}

const handleReportRheaSwapSubmission: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    rheaSwapSessions.reportSubmission(message.quoteHandle as string)
  )
  return true
}

const handleDiscardRheaSwap: RuntimeHandler = (message, _sender, sendResponse) => {
  const runtime = requireRheaSwapRuntime(sendResponse)
  if (!runtime) return true
  const rheaSwapSessions = runtime.rheaSwapSessions
  respondWithSwapResult(
    sendResponse,
    (async () => {
      const handle = message.quoteHandle as string
      if (await backgroundState.swapActions?.hasSignedPending(handle)) return
      await rheaSwapSessions.discard(handle)
    })(),
    true
  )
  return true
}

const handleStartRheaSwapMonitor: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundServices.rheaSwapTransactionMonitor) {
    const error = 'RHEA Swap monitor is unavailable'
    console.error(error)
    sendResponse({ success: false, error })
    return true
  }
  backgroundServices.rheaSwapTransactionMonitor
    .add(message.transaction)
    .then(() => sendResponse({ success: true }))
    .catch(error => {
      console.error(error)
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start RHEA Swap monitor'
      })
    })
  return true
}

const handleRegisterIntentsProgress: RuntimeHandler = (message, _sender, sendResponse) => {
  transactionMonitor
    .addTransaction(message.progress)
    .then(() => sendResponse({ success: true }))
    .catch(err =>
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to save Intents progress'
      })
    )
  return true
}

const handleGetIntentsProgress: RuntimeHandler = (message, _sender, sendResponse) => {
  transactionMonitor
    .getProgress(message.accountKey)
    .then(progress => sendResponse({ success: true, progress }))
    .catch(err =>
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to load Intents progress'
      })
    )
  return true
}

export const swapExtensionHandlers: RuntimeHandlerMap = {
  START_COMBINED_EVM_SWAP: handleStartCombinedEvmSwap,
  GET_COMBINED_EVM_SWAP: handleGetCombinedEvmSwap,
  SAVE_SWAP_APPROVAL_CONTINUATION: handleSaveSwapApprovalContinuation,
  GET_SWAP_APPROVAL_CONTINUATION: handleGetSwapApprovalContinuation,
  CONTINUE_SWAP_AFTER_APPROVAL: handleContinueSwapAfterApproval,
  CLEAR_SWAP_APPROVAL_CONTINUATION: handleClearSwapApprovalContinuation
}

export const swapHandlers: RuntimeHandlerMap = {
  GET_SWAP_TOKEN_CATALOG: handleGetSwapTokenCatalog,
  RESOLVE_RHEA_OMNI_ACCOUNT: handleResolveRheaOmniAccount,
  CONFIRM_RHEA_OMNI_TRADE: handleConfirmRheaOmniTrade,
  GET_RHEA_ORDER_AUTHORIZATION: handleGetRheaOrderAuthorization,
  AUTHORIZE_RHEA_ORDER_STATUS: handleAuthorizeRheaOrderStatus,
  READ_RHEA_SWAP_NEAR_NATIVE_HOLD: handleReadRheaSwapNearNativeHold,
  READ_RHEA_SWAP_NEAR_NETWORK_FEE: handleReadRheaSwapNearNetworkFee,
  READ_NEAR_WRAP_EXCHANGE_SPENDABLE: handleReadNearWrapExchangeSpendable,
  GET_RHEA_SWAP_TOKENS: handleGetRheaSwapTokens,
  QUOTE_RHEA_SWAP: handleQuoteRheaSwap,
  SELECT_RHEA_SWAP_ROUTE: handleSelectRheaSwapRoute,
  PREPARE_RHEA_SWAP: handlePrepareRheaSwap,
  GET_RHEA_SWAP_EVM_PLAN: handleGetRheaSwapEvmPlan,
  GET_RHEA_SWAP_EVM_SIGNATURE_PLAN: handleGetRheaSwapEvmSignaturePlan,
  PREPARE_RHEA_SWAP_EXECUTION: handlePrepareRheaSwapExecution,
  CONFIRM_RHEA_SWAP_EXECUTION: handleConfirmRheaSwapExecution,
  CANCEL_RHEA_SWAP_EXECUTION: handleCancelRheaSwapExecution,
  RECORD_RHEA_SWAP_SUBMISSION: handleRecordRheaSwapSubmission,
  REPORT_RHEA_SWAP_SUBMISSION: handleReportRheaSwapSubmission,
  DISCARD_RHEA_SWAP: handleDiscardRheaSwap,
  START_RHEA_SWAP_MONITOR: handleStartRheaSwapMonitor,
  REGISTER_INTENTS_PROGRESS: handleRegisterIntentsProgress,
  GET_INTENTS_PROGRESS: handleGetIntentsProgress
}
