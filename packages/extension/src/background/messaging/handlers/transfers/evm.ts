import { backgroundState } from '../../../bootstrap/runtime-state'
import { evmFeatureRuntimePolicy } from '../../../bootstrap/feature-flags'
import { isBoundPrivateMove } from '../../../hardware/private-account'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { parseEvmTransferIntent } from '@/infrastructure/chains/evm'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { logDebugTiming, logger } from '@/lib/logger'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { EVM_TRANSACTION_MONITOR_ALARM } from '../../../chains/evm/evm-transaction-monitor'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { createConfiguredEvmRpcClient, EvmRpcError } from '@/infrastructure/chains/evm'
import { estimateEvmFirstConfirmation } from '../../../chains/evm/evm-confirmation-estimate'
import { hasBackgroundEvmTransferCapability } from '../../../chains/evm/evm-transfer'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { mapEvmWalletRuntimeError } from '../../../chains/evm/evm-wallet-runtime-error'
import { getErrorCause } from '@/lib/errors'
import { senderIsRegisteredSigningHost } from '../../../hardware/signing-host'

import type { RuntimeHandler, RuntimeHandlerMap, RuntimeSendResponse } from '../../types'

function requireEvmTransferRouter(sendResponse: RuntimeSendResponse) {
  if (!backgroundState.evmTransferRouter) {
    sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
    return null
  }
  return backgroundState.evmTransferRouter
}

function acceptsEvmSigningSender(sender: chrome.runtime.MessageSender) {
  return (
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') ||
    isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
    senderIsRegisteredSigningHost(sender)
  )
}

function respondWithEvmOperation(
  message: {
    type: string
    transactionId?: unknown
    rheaSwapBinding?: unknown
    nearIntentsBinding?: unknown
  },
  sendResponse: RuntimeSendResponse,
  operation: Promise<unknown>,
  debugRequestId?: string,
  operationStartedAt?: number
) {
  void operation
    .then(result => {
      if (debugRequestId && operationStartedAt !== undefined) {
        logDebugTiming(debugRequestId, 'background-evm-prepare', operationStartedAt)
      }
      if (
        ['APPROVE_EVM_TRANSFER', 'SUBMIT_KEYSTONE_EVM_SIGNATURE', 'RESUME_EVM_TRANSFER'].includes(
          message.type
        )
      ) {
        void chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
      }
      if (message.type === 'SUBMIT_KEYSTONE_EVM_SIGNATURE') {
        void chrome.runtime
          .sendMessage({
            type: 'LEDGER_DURABLE_SIGNING_COMPLETED',
            family: 'evm',
            transactionId: message.transactionId
          })
          .catch(() => {})
      }
      sendResponse({ result })
    })
    .catch(error => {
      if (message.rheaSwapBinding || message.nearIntentsBinding) {
        console.error(getErrorCause(error))
      } else {
        logger.warn(
          `[EVM Transfer] ${message.type} failed (${error instanceof Error ? error.name : 'UnknownError'})`
        )
        console.error('[EVM Transfer] Request failed', {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: error instanceof Error ? error.message : 'EVM transfer request failed',
          ...(error instanceof EvmRpcError
            ? { rpcErrorCode: error.code, rpcCode: error.rpcCode, rpcMethod: error.rpcMethod }
            : {})
        })
      }
      sendResponse({ error: mapEvmWalletRuntimeError(error, message.type) })
    })
}

const handleEstimateEvmTransferFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.estimateTransferFee(
      message.intent,
      message.feeSelection,
      message.executionMode,
      message.stationPaysGas
    )
  )
  return true
}

const handleEstimateEvmContractCallFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.estimateContractCallFee(
      message.intent,
      message.feeSelection,
      message.executionMode,
      message.stationPaysGas
    )
  )
  return true
}

const handlePrepareEvmTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  const debugRequestId =
    typeof message.debugRequestId === 'string' ? message.debugRequestId : undefined
  const operationStartedAt = performance.now()
  respondWithEvmOperation(
    message,
    sendResponse,
    (async () => {
      if (!message.nearIntentsBinding && !message.rheaSwapBinding) {
        const intent = parseEvmTransferIntent(message.intent)
        const catalog = await backgroundState.accountNetworksCoordinator.readCatalog()
        if (!catalog) throw new Error('Wallet accounts are unavailable')
        const chainId = parseAssetId(intent.assetId).chainId
        const withdraw = message.executionMode === 'private'
        if (!isBoundPrivateMove(catalog, chainId, intent.recipient, withdraw)) {
          if (withdraw) throw new Error('Use Withdraw to transfer from your Incognito account.')
          if (resolveEvmAddressRole(intent.recipient, chainId, catalog.accounts) === 'confidential')
            throw new Error('Use Deposit to transfer to your Incognito account.')
        }
      }
      return router.prepare(
        message.intent,
        message.nearIntentsBinding,
        message.feeSelection ?? message.feeTier,
        message.executionMode,
        message.rheaSwapBinding,
        debugRequestId
      )
    })(),
    debugRequestId,
    operationStartedAt
  )
  return true
}

const handlePrepareEvmContractCall: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  const debugRequestId =
    typeof message.debugRequestId === 'string' ? message.debugRequestId : undefined
  const operationStartedAt = performance.now()
  respondWithEvmOperation(
    message,
    sendResponse,
    router.prepareContractCall(
      message.intent,
      message.feeSelection ?? message.feeTier,
      message.rheaSwapBinding,
      message.executionMode,
      debugRequestId
    ),
    debugRequestId,
    operationStartedAt
  )
  return true
}

const handleGetEvmTokenAllowance: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.getTokenAllowance(
      message.chainId,
      message.token,
      message.spender,
      message.expectedOwner,
      message.executionMode
    )
  )
  return true
}

const handlePrepareEvmCancel: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.prepareCancel(
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  )
  return true
}

const handlePrepareEvmSpeedUp: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.prepareSpeedUp(
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  )
  return true
}

const handleEstimateEvmReplacementFee: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.estimateReplacementFee(
      message.action,
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  )
  return true
}

const handleGetEvmNonceRecovery: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.getNonceRecovery(message.chainId, message.executionMode)
  )
  return true
}

const handlePrepareEvmNonceRecovery: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.prepareNonceRecovery(message.chainId, message.executionMode, message.feeSelection)
  )
  return true
}

const handleGetPendingEvmTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(message, sendResponse, router.getPendingApproval(message.transactionId))
  return true
}

const handleApproveEvmTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(
    message,
    sendResponse,
    router.approve(message.transactionId, message.payloadFingerprint)
  )
  return true
}

const handleGetKeystoneEvmSigningRequest: RuntimeHandler = (message, sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  if (!acceptsEvmSigningSender(sender)) {
    sendResponse({ error: createEvmWalletRuntimeError('invalid-request') })
    return true
  }
  respondWithEvmOperation(
    message,
    sendResponse,
    router.getExternalSigningRequest(message.transactionId)
  )
  return true
}

const handleSubmitKeystoneEvmSignature: RuntimeHandler = (message, sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  if (!acceptsEvmSigningSender(sender)) {
    sendResponse({ error: createEvmWalletRuntimeError('invalid-request') })
    return true
  }
  respondWithEvmOperation(
    message,
    sendResponse,
    router.submitExternalSignature(
      message.transactionId,
      message.payloadFingerprint,
      message.signatureCborBase64
    )
  )
  return true
}

const handleRejectEvmTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(message, sendResponse, router.reject(message.transactionId))
  return true
}

const handleResumeEvmTransfer: RuntimeHandler = (message, _sender, sendResponse) => {
  const router = requireEvmTransferRouter(sendResponse)
  if (!router) return true
  respondWithEvmOperation(message, sendResponse, router.resumeBroadcast(message.transactionId))
  return true
}

const handleGetEvmConfirmationEstimate: RuntimeHandler = (message, _sender, sendResponse) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 2_500)
  void (async () => {
    if (!evmFeatureRuntimePolicy.newOperationsEnabled) return null
    const chainId = parseChainId(message.chainId)
    if (chainId.namespace !== 'eip155') return null
    const network = resolveEvmNetworkCatalog(
      DEFAULT_NETWORK,
      getActiveChainEndpointSettings()
    ).find(candidate => candidate.chainId === chainId.id)
    if (!network || !hasBackgroundEvmTransferCapability(network)) return null
    const rpc = createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
    return estimateEvmFirstConfirmation(
      rpc,
      {
        chainId: chainId.id,
        maxFeePerGasWei: message.maxFeePerGasWei as string,
        maxPriorityFeePerGasWei: message.maxPriorityFeePerGasWei as string
      },
      controller.signal
    )
  })()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ result: null }))
    .finally(() => clearTimeout(timeout))
  return true
}

export const transfers_evmHandlers: RuntimeHandlerMap = {
  ESTIMATE_EVM_TRANSFER_FEE: handleEstimateEvmTransferFee,
  ESTIMATE_EVM_CONTRACT_CALL_FEE: handleEstimateEvmContractCallFee,
  PREPARE_EVM_TRANSFER: handlePrepareEvmTransfer,
  PREPARE_EVM_CONTRACT_CALL: handlePrepareEvmContractCall,
  GET_EVM_TOKEN_ALLOWANCE: handleGetEvmTokenAllowance,
  PREPARE_EVM_CANCEL: handlePrepareEvmCancel,
  PREPARE_EVM_SPEED_UP: handlePrepareEvmSpeedUp,
  ESTIMATE_EVM_REPLACEMENT_FEE: handleEstimateEvmReplacementFee,
  GET_EVM_NONCE_RECOVERY: handleGetEvmNonceRecovery,
  PREPARE_EVM_NONCE_RECOVERY: handlePrepareEvmNonceRecovery,
  GET_PENDING_EVM_TRANSFER: handleGetPendingEvmTransfer,
  APPROVE_EVM_TRANSFER: handleApproveEvmTransfer,
  GET_KEYSTONE_EVM_SIGNING_REQUEST: handleGetKeystoneEvmSigningRequest,
  SUBMIT_KEYSTONE_EVM_SIGNATURE: handleSubmitKeystoneEvmSignature,
  REJECT_EVM_TRANSFER: handleRejectEvmTransfer,
  RESUME_EVM_TRANSFER: handleResumeEvmTransfer,
  GET_EVM_CONFIRMATION_ESTIMATE: handleGetEvmConfirmationEstimate
}
