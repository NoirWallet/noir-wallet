import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { parseAssetId } from '@/core/chains/registry'
import {
  EvmRpcError,
  EvmTransactionError,
  parseEvmTransferIntent
} from '@/infrastructure/chains/evm'
import { logDebugTiming, logger } from '@/lib/logger'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import type { MessageHandlers, MessageHandler } from '../../message-dispatch'
import type { AccountNetworksCoordinator } from '../../account/account-networks'
import { EVM_TRANSACTION_MONITOR_ALARM } from './evm-transaction-monitor'
import type { EvmTransferExecutionMode } from './evm-transfer-controller'
import type { BackgroundEvmTransferRouter } from './evm-transfer-router'
import { runtimeFailure } from '@/background/runtime/response'
import { mapEvmWalletRuntimeError } from './evm-wallet-runtime-error'

interface EvmExecutionOptions {
  readonly executionMode?: EvmTransferExecutionMode
  readonly feeSelection?: unknown
}

interface EvmChainMessage extends EvmExecutionOptions {
  readonly chainId: string
}

interface EvmFeeEstimateMessage extends EvmExecutionOptions {
  readonly intent: unknown
}

interface EvmPrepareMessage extends EvmFeeEstimateMessage {
  readonly rheaSwapBinding?: unknown
  readonly feeTier?: unknown
}

interface EvmPrepareTransferMessage extends EvmPrepareMessage {
  readonly nearIntentsBinding?: unknown
}

interface EvmReplacementMessage extends EvmChainMessage {
  readonly originalTransactionId: string
}

interface EvmAllowanceMessage extends EvmChainMessage {
  readonly token: string
  readonly spender: string
  readonly expectedOwner: string
}

interface TransferRequest {
  readonly transactionId: string
}

interface TransferApprovalRequest extends TransferRequest {
  readonly payloadFingerprint: string
}

interface EvmTransferMessageOptions {
  readonly getRouter: () => BackgroundEvmTransferRouter | null
  readonly readCatalog: AccountNetworksCoordinator['readCatalog']
}

export function createEvmTransferHandlers(options: EvmTransferMessageOptions) {
  function handle<Message>(
    run: (
      router: BackgroundEvmTransferRouter,
      message: Message,
      debugRequestId: string | undefined
    ) => Promise<unknown>,
    { hardwareOnly = false, monitor = false, timePreparation = false } = {}
  ): MessageHandler<Message & { readonly type: string; readonly debugRequestId?: string }> {
    return (message, sender, sendResponse) => {
      const router = options.getRouter()
      if (!router) {
        sendResponse(runtimeFailure(createEvmWalletRuntimeError('unavailable')))
        return true
      }
      if (
        hardwareOnly &&
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') &&
        !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign')
      ) {
        sendResponse(runtimeFailure(createEvmWalletRuntimeError('invalid-request')))
        return true
      }

      const debugRequestId = timePreparation ? message.debugRequestId : undefined
      const operationStartedAt = performance.now()
      void run(router, message, debugRequestId)
        .then(result => {
          if (debugRequestId) {
            logDebugTiming(debugRequestId, 'background-evm-prepare', operationStartedAt)
          }
          if (monitor) {
            void chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
          }
          sendResponse(result)
        })
        .catch(error => {
          logger.warn(
            `[EVM Transfer] ${message.type} failed (${error instanceof Error ? error.name : 'UnknownError'})`
          )
          console.error('[EVM Transfer] Request failed', {
            operation: message.type,
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorMessage: error instanceof Error ? error.message : 'EVM transfer request failed',
            ...(error instanceof EvmRpcError
              ? { rpcErrorCode: error.code, rpcCode: error.rpcCode, rpcMethod: error.rpcMethod }
              : error instanceof EvmTransactionError && error.rpcFailure
                ? {
                    rpcErrorCode: error.code,
                    rpcCode: error.rpcFailure.code,
                    rpcMethod: error.rpcFailure.method
                  }
                : {})
          })
          sendResponse(runtimeFailure(mapEvmWalletRuntimeError(error, message.type)))
        })
      return true
    }
  }

  return {
    'network/transfer|estimate-fee|evm': handle((router, message: EvmFeeEstimateMessage) =>
      router.estimateTransferFee(message.intent, message.feeSelection, message.executionMode)
    ),
    'network/transfer|estimate-contract-fee|evm': handle((router, message: EvmFeeEstimateMessage) =>
      router.estimateContractCallFee(message.intent, message.feeSelection, message.executionMode)
    ),
    'network/transfer|prepare|evm': handle(
      (_router, message: EvmPrepareTransferMessage, debugRequestId) =>
        prepareEvmTransfer(message, options, debugRequestId),
      { timePreparation: true }
    ),
    'network/transfer|prepare-contract|evm': handle(
      (router, message: EvmPrepareMessage, debugRequestId) =>
        router.prepareContractCall(
          message.intent,
          message.feeSelection ?? message.feeTier,
          message.rheaSwapBinding,
          message.executionMode,
          debugRequestId
        ),
      { timePreparation: true }
    ),
    'network/transfer|allowance|evm': handle((router, message: EvmAllowanceMessage) =>
      router.getTokenAllowance(
        message.chainId,
        message.token,
        message.spender,
        message.expectedOwner,
        message.executionMode
      )
    ),
    'network/transfer|cancel|evm': handle((router, message: EvmReplacementMessage) =>
      router.prepareCancel(
        message.chainId,
        message.originalTransactionId,
        message.executionMode,
        message.feeSelection
      )
    ),
    'network/transfer|speed-up|evm': handle((router, message: EvmReplacementMessage) =>
      router.prepareSpeedUp(
        message.chainId,
        message.originalTransactionId,
        message.executionMode,
        message.feeSelection
      )
    ),
    'network/transfer|estimate-replacement-fee|evm': handle(
      (
        router,
        message: EvmReplacementMessage & {
          readonly action: Parameters<BackgroundEvmTransferRouter['estimateReplacementFee']>[0]
        }
      ) =>
        router.estimateReplacementFee(
          message.action,
          message.chainId,
          message.originalTransactionId,
          message.executionMode,
          message.feeSelection
        )
    ),
    'network/transfer|estimate-nonce-fee|evm': handle((router, message: EvmChainMessage) =>
      router.estimateNonceRecoveryFee(message.chainId, message.executionMode, message.feeSelection)
    ),
    'network/transfer|nonce|evm': handle((router, message: EvmChainMessage) =>
      router.getNonceRecovery(message.chainId, message.executionMode)
    ),
    'network/transfer|prepare-nonce|evm': handle((router, message: EvmChainMessage) =>
      router.prepareNonceRecovery(message.chainId, message.executionMode, message.feeSelection)
    ),
    'network/transfer|pending|evm': handle((router, message: TransferRequest) =>
      router.getPendingApproval(message.transactionId)
    ),
    'network/transfer|approve|evm': handle(
      (router, message: TransferApprovalRequest) =>
        router.approve(message.transactionId, message.payloadFingerprint),
      { monitor: true }
    ),
    'network/transfer|keystone-sign|evm': handle(
      (router, message: TransferRequest) => router.getExternalSigningRequest(message.transactionId),
      { hardwareOnly: true }
    ),
    'network/transfer|keystone-submit|evm': handle(
      (router, message: TransferApprovalRequest & { readonly signatureCborBase64: string }) =>
        router.submitExternalSignature(
          message.transactionId,
          message.payloadFingerprint,
          message.signatureCborBase64
        ),
      { hardwareOnly: true, monitor: true }
    ),
    'network/transfer|reject|evm': handle((router, message: TransferRequest) =>
      router.reject(message.transactionId)
    ),
    'network/transfer|resume|evm': handle(
      (router, message: TransferRequest) => router.resumeBroadcast(message.transactionId),
      { monitor: true }
    )
  } satisfies MessageHandlers
}

async function prepareEvmTransfer(
  message: EvmPrepareTransferMessage,
  { readCatalog, getRouter }: EvmTransferMessageOptions,
  debugRequestId: string | undefined
) {
  if (!message.nearIntentsBinding && !message.rheaSwapBinding) {
    if (message.executionMode === 'private') {
      throw new Error('Use Withdraw to transfer from your Incognito account.')
    }
    const intent = parseEvmTransferIntent(message.intent)
    const catalog = await readCatalog()
    if (!catalog) throw new Error('Wallet accounts are unavailable')
    if (
      resolveEvmAddressRole(
        intent.recipient,
        parseAssetId(intent.assetId).chainId,
        catalog.accounts
      ) === 'confidential'
    ) {
      throw new Error('Use Deposit to transfer to your Incognito account.')
    }
  }
  const router = getRouter()
  if (!router) throw new TypeError('EVM transfers are unavailable')
  return router.prepare(
    message.intent,
    message.nearIntentsBinding,
    message.feeSelection ?? message.feeTier,
    message.executionMode,
    message.rheaSwapBinding,
    debugRequestId
  )
}
