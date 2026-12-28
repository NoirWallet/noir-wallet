import { evmState } from '../../../chains/evm/runtime-state'
import { backgroundState } from '../../../bootstrap/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { evmFeatureRuntimePolicy } from '../../../bootstrap/feature-flags'
import { isBoundPrivateMove } from '../../../hardware/private-account'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { parseEvmTransferIntent } from '@/infrastructure/chains/evm'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { logDebugTiming, logger } from '@/lib/logger'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { EVM_TRANSACTION_MONITOR_ALARM } from '../../../chains/evm/evm-transaction-monitor'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import { createConfiguredEvmRpcClient, EvmRpcError } from '@/infrastructure/chains/evm'
import { estimateEvmFirstConfirmation } from '@/services/chains/evm/confirmation-estimate'
import { hasBackgroundEvmTransferCapability } from '../../../chains/evm/evm-transfer'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { mapEvmWalletRuntimeError } from '../../../chains/evm/evm-wallet-runtime-error'
import { getErrorCause } from '@/lib/errors'
import type { RuntimeHandlerMap } from '../../types'
import { transferHandlers } from './operation'

const transfer = transferHandlers(
  () => evmState.router,
  createEvmWalletRuntimeError,
  (error, message) => {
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
    return mapEvmWalletRuntimeError(error, message.type)
  },
  EVM_TRANSACTION_MONITOR_ALARM
)

async function timedPrepare(
  requestId: unknown,
  prepare: (debugRequestId?: string) => Promise<unknown>
) {
  const debugRequestId = typeof requestId === 'string' ? requestId : undefined
  const startedAt = performance.now()
  const result = await prepare(debugRequestId)
  if (debugRequestId) logDebugTiming(debugRequestId, 'background-evm-prepare', startedAt)
  return result
}

export const evmTransferHandlers = {
  ESTIMATE_EVM_TRANSFER_FEE: transfer((router, message) =>
    router.estimateTransferFee(
      message.intent,
      message.feeSelection,
      message.executionMode,
      message.stationPaysGas
    )
  ),
  ESTIMATE_EVM_CONTRACT_CALL_FEE: transfer((router, message) =>
    router.estimateContractCallFee(
      message.intent,
      message.feeSelection,
      message.executionMode,
      message.stationPaysGas
    )
  ),
  PREPARE_EVM_TRANSFER: transfer((router, message) =>
    timedPrepare(message.debugRequestId, async debugRequestId => {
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
    })
  ),
  PREPARE_EVM_CONTRACT_CALL: transfer((router, message) =>
    timedPrepare(message.debugRequestId, debugRequestId =>
      router.prepareContractCall(
        message.intent,
        message.feeSelection ?? message.feeTier,
        message.rheaSwapBinding,
        message.executionMode,
        debugRequestId
      )
    )
  ),
  GET_EVM_TOKEN_ALLOWANCE: transfer((router, message) =>
    router.getTokenAllowance(
      message.chainId,
      message.token,
      message.spender,
      message.expectedOwner,
      message.executionMode
    )
  ),
  PREPARE_EVM_CANCEL: transfer((router, message) =>
    router.prepareCancel(
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  ),
  PREPARE_EVM_SPEED_UP: transfer((router, message) =>
    router.prepareSpeedUp(
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  ),
  ESTIMATE_EVM_REPLACEMENT_FEE: transfer((router, message) =>
    router.estimateReplacementFee(
      message.action,
      message.chainId,
      message.originalTransactionId,
      message.executionMode,
      message.feeSelection
    )
  ),
  GET_EVM_NONCE_RECOVERY: transfer((router, message) =>
    router.getNonceRecovery(message.chainId, message.executionMode)
  ),
  PREPARE_EVM_NONCE_RECOVERY: transfer((router, message) =>
    router.prepareNonceRecovery(message.chainId, message.executionMode, message.feeSelection)
  ),
  GET_PENDING_EVM_TRANSFER: transfer((router, message) =>
    router.getPendingApproval(message.transactionId)
  ),
  APPROVE_EVM_TRANSFER: transfer(
    (router, message) =>
      getTrustedChainAdapter({
        family: 'evm',
        capability: 'transaction',
        scope: router
      }).transaction.approve(message.transactionId, message.payloadFingerprint),
    { monitor: true }
  ),
  GET_KEYSTONE_EVM_SIGNING_REQUEST: transfer(
    (router, message) => router.getExternalSigningRequest(message.transactionId),
    { signing: 'evm' }
  ),
  SUBMIT_KEYSTONE_EVM_SIGNATURE: transfer(
    (router, message) =>
      router.submitExternalSignature(
        message.transactionId,
        message.payloadFingerprint,
        message.signatureCborBase64
      ),
    { monitor: true, signing: 'evm' }
  ),
  REJECT_EVM_TRANSFER: transfer((router, message) => router.reject(message.transactionId)),
  RESUME_EVM_TRANSFER: transfer(
    (router, message) =>
      getTrustedChainAdapter({
        family: 'evm',
        capability: 'transaction',
        scope: router
      }).transaction.resume(message.transactionId),
    { monitor: true }
  ),
  GET_EVM_CONFIRMATION_ESTIMATE: (message, _sender, sendResponse) => {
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
} satisfies RuntimeHandlerMap
