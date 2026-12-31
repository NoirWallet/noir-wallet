import {
  getEvmNetworkConfig,
  findBuiltinEvmNetworkConfig,
  type EvmNetworkConfig
} from '@/config/networks'
import type { RpcEndpointOption } from '@/config/rpc-endpoints'
import { getEvmRpcEndpointOptions } from '../managed-rpc-endpoints'
import type { Network } from '@/types'
import {
  findChainEndpointOverride,
  getActiveChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import {
  type EvmBalanceRpc,
  type EvmBroadcastRpc,
  type EvmContractRpc,
  type EvmDAppReadRpc,
  type EvmNonceQueueEndpointSelector,
  type EvmSequentialSimulationRpc,
  type EvmTransactionRpc
} from './evm-rpc-client'
import { createEvmRpcFailoverClient } from './evm-rpc-failover-client'
import { createEvmBlockscoutHistoryClient } from './evm-blockscout-history-client'
import type {
  EvmActivityHistorySource,
  ReadEvmAddressActivityInput,
  FindEvmConfirmedReplacementInput
} from './evm-indexed-activity'
import {
  createEvmHistoryCapabilities,
  createEvmHistoryClient,
  type EvmHistoryClient
} from './evm-history-client'
import {
  createCachedEvmHistoryBatchSource,
  createCachedEvmActivityHistorySource,
  createCachedOnlyEvmActivityHistorySource
} from './evm-cached-history-source'

const evmHistoryApiOrigin =
  typeof __EVM_HISTORY_API_ORIGIN__ === 'string' ? __EVM_HISTORY_API_ORIGIN__ : ''
const historyCapabilities = evmHistoryApiOrigin
  ? createEvmHistoryCapabilities(evmHistoryApiOrigin)
  : undefined

export function createConfiguredEvmRpcClient(
  network: Network,
  configuredNetwork: EvmNetworkConfig = getEvmNetworkConfig(network),
  purpose?: 'portfolio'
): EvmBalanceRpc &
  EvmContractRpc &
  EvmTransactionRpc &
  EvmBroadcastRpc &
  EvmDAppReadRpc &
  EvmSequentialSimulationRpc &
  EvmNonceQueueEndpointSelector {
  const builtin = findBuiltinEvmNetworkConfig(network, configuredNetwork.chainId)
  const bundled = builtin ? getEvmRpcEndpointOptions(network, configuredNetwork.chainId) : []
  const preferredUrl = new URL(configuredNetwork.rpcUrl).toString()
  const matching = bundled.find(option => new URL(option.url).toString() === preferredUrl)
  const preferred: RpcEndpointOption =
    matching ??
    Object.freeze({ id: 'preferred', label: 'Preferred', url: configuredNetwork.rpcUrl })
  const manuallySelected = findChainEndpointOverride(
    getActiveChainEndpointSettings(),
    configuredNetwork.chainId
  )?.rpc
  const endpoints = manuallySelected
    ? [preferred]
    : builtin
      ? () => getEvmRpcEndpointOptions(network, configuredNetwork.chainId)
      : [preferred]
  return createEvmRpcFailoverClient({
    chainId: configuredNetwork.chainId,
    endpoints,
    timeoutMs: purpose === 'portfolio' && builtin && !manuallySelected ? 2_500 : undefined
  })
}

export { attestEvmRpcEndpoint, type AttestEvmRpcEndpointInput } from './evm-network-attestation'

const EVM_HISTORY_ASSET_KEY = 'all-erc20-v1'

function createProxySource(chainId: string, history: EvmHistoryClient): EvmActivityHistorySource {
  const readAddressActivityWithMetadata = async (input: ReadEvmAddressActivityInput) => {
    const result = (await history.readAddressActivities([{ ...input, chainId }], input.signal)).get(
      chainId
    )
    if (!result || 'error' in result || 'incomplete' in result) {
      throw result && 'error' in result ? result.error : new Error('Missing EVM history result')
    }
    return { items: result.items, hasMore: result.hasMore ?? false }
  }
  return createCachedEvmActivityHistorySource({
    chainId,
    trackedAssetKey: EVM_HISTORY_ASSET_KEY,
    source: Object.freeze({
      readAddressActivity: async (input: ReadEvmAddressActivityInput) =>
        (await readAddressActivityWithMetadata(input)).items,
      readAddressActivityWithMetadata,
      findConfirmedReplacement: (input: FindEvmConfirmedReplacementInput) =>
        history.findConfirmedReplacement(chainId, input)
    })
  })
}

export function createEvmHistoryRoutes(configs: readonly EvmNetworkConfig[]) {
  const chains = configs.map(({ chainId, nativeCurrency, historyApiUrl }) => ({
    chainId,
    historyApiUrl,
    nativeAssetId: `${chainId}/slip44:${nativeCurrency.slip44Reference}`
  }))
  const history =
    evmHistoryApiOrigin && chains.length
      ? createEvmHistoryClient(evmHistoryApiOrigin, chains)
      : undefined
  const batch =
    history &&
    createCachedEvmHistoryBatchSource({
      source: history,
      trackedAssetKey: EVM_HISTORY_ASSET_KEY
    })
  const entries = chains.map(({ chainId, nativeAssetId, historyApiUrl: apiUrl }) => {
    const direct = apiUrl
      ? createCachedEvmActivityHistorySource({
          chainId,
          trackedAssetKey: EVM_HISTORY_ASSET_KEY,
          source: createEvmBlockscoutHistoryClient({ chainId, apiUrl, nativeAssetId })
        })
      : undefined
    const fallback = direct
      ? { chainId, kind: 'direct' as const, source: direct }
      : {
          chainId,
          kind: 'cache' as const,
          source: createCachedOnlyEvmActivityHistorySource({ chainId })
        }
    const proxy = history && {
      chainId,
      kind: 'proxy' as const,
      source: createProxySource(chainId, history)
    }
    return { fallback, proxy }
  })
  return {
    chainIds: new Set<string>(chains.map(chain => chain.chainId)),
    async resolve() {
      const supported = batch && (await historyCapabilities?.())
      const sources = entries.map(({ proxy, fallback }) =>
        proxy && supported?.has(proxy.chainId) ? proxy : fallback
      )
      return { sources, batch }
    }
  }
}

export type {
  EvmActivityHistorySource,
  EvmConfirmedReplacement,
  FindEvmConfirmedReplacementInput,
  ReadEvmAddressActivityInput
} from './evm-indexed-activity'

export { readEvmPortfolioSource, type ReadEvmPortfolioInput } from './evm-balance-reader'
export { parseEvmAccountBinding, type EvmAccountBinding } from './evm-account'
export { readErc20Metadata } from './evm-erc20-metadata-reader'
export {
  deriveEvmFeeTierQuote,
  deriveEvmLegacyFeeQuote,
  areEvmFeeSelectionsEqual,
  formatEvmPriorityFeeGwei,
  formatEvmWeiAsGwei,
  parseEvmFeeSelection,
  parseEvmPriorityFeeGwei,
  type EvmFeeSelection,
  type EvmFeeTierQuote
} from './evm-fee-tier'
export {
  ChromeUserEvmAssetCatalogRepository,
  getUserEvmAssetCatalogStorageKey,
  parseUserEvmAssetCatalogSnapshot,
  type UserEvmAssetCatalogRepository
} from './chrome-user-evm-asset-catalog'
export {
  ChromeDetectedEvmAssetCatalogRepository,
  getDetectedEvmAssetCatalogStorageKey,
  parseDetectedEvmAssetCatalogSnapshot
} from './chrome-detected-evm-asset-catalog'
export {
  EvmTokenDiscoveryClient,
  type EvmTokenDiscoverySource,
  type DetectedEvmTokenCandidate
} from './evm-token-discovery-client'
export {
  UserEvmAssetCoordinator,
  type UserEvmAssetCoordinatorOptions
} from './user-evm-asset-coordinator'
export {
  EvmPortfolioCoordinator,
  loadActiveEvmPortfolioContext,
  type ActiveEvmPortfolioContext,
  type ActiveEvmPortfolioSource,
  type EvmPortfolioStorageRepository,
  type EvmPortfolioCoordinatorOptions
} from './evm-portfolio-coordinator'
export {
  EVM_TRANSACTION_ERROR_CODES,
  EvmTransactionError,
  assertEvmTransferFresh,
  assertEvmSigningSummaryMatchesPrepared,
  buildEvmCancelTransaction,
  buildEvmContractCall,
  buildEvmNonceRecoveryTransaction,
  buildEvmSpeedUpTransaction,
  buildEvmTransfer,
  estimateBuiltEvmTransactionFee,
  estimateEvmContractCallFee,
  estimateEvmTransferFee,
  computeEvmSigningPayloadFingerprint,
  createEvmSigningSummary,
  createEvmSigningPreparePayload,
  parseEvmContractCallIntent,
  parseEvmTransferIntent,
  parsePreparedEvmTransfer,
  type BuildEvmContractCallInput,
  type EvmReviewedFeeBudget,
  type BuildEvmCancelInput,
  type BuildEvmNonceRecoveryInput,
  type BuildEvmSpeedUpInput,
  type BuildEvmTransferInput,
  type EvmContractCallIntent,
  type EvmFeeEstimate,
  type EvmEip1559Transaction,
  type EvmTransactionErrorCode,
  type EvmSigningPreparePayload,
  type EvmTransferIntent,
  type PeaEvmExecutionAccount,
  type PreparedEvmTransfer
} from './evm-transaction-builder'
export { addEvmL1FeeWei, isOpStackEvmChain } from './evm-op-stack-fee'
export {
  broadcastSignedEvmTransaction,
  observeEvmTransaction,
  type BroadcastSignedEvmTransactionInput,
  type EvmTransactionObservation
} from './evm-transaction-observer'
export {
  assertSignedEvmTransactionMatchesPrepared,
  createKeystoneSignedEvmTransaction,
  serializePreparedEvmUnsignedTransaction,
  type SignedEvmTransactionEnvelope
} from './evm-signed-transaction'
export {
  createEvmTransactionSegmentEvent,
  type CreateEvmTransactionSegmentEventInput
} from './evm-transaction-lifecycle'
export { createEvmTransferGraph, type CreateEvmTransferGraphInput } from './evm-transaction-graph'
export {
  ChromeSessionEvmPendingTransferStore,
  parsePendingEvmTransfer,
  type AwaitingApprovalEvmTransfer,
  type AwaitingExternalSignatureEvmTransfer,
  type EvmExternalSignerBinding,
  type EvmPendingTransferStore,
  type PendingEvmTransfer,
  type PendingEvmSigningTransfer,
  type SignedPendingEvmTransfer
} from './evm-pending-transfer-store'
export {
  EvmTransferOrchestrator,
  type ApproveEvmTransferInput,
  type ContinueEvmTransferInput,
  type EvmExternalSignatureRequired,
  type EvmExternalSigningRequest,
  type EvmTransferApprovalResult,
  type EvmTransferOrchestratorOptions,
  type EvmTransferSigningPort,
  type EvmTransferSubmission,
  type PreparedEvmTransferApproval,
  type PrepareEvmTransferInput,
  type PrepareEvmCancelInput,
  type EvmNonceRecoveryState,
  type SubmitEvmExternalSignatureInput
} from './evm-transfer-orchestrator'
export { isEvmSpeedUpReplacement } from './evm-speed-up'
export {
  EvmTransactionMonitor,
  type EvmTransactionMonitorOptions,
  type EvmTransactionMonitorResult
} from './evm-transaction-monitor'
export {
  EVM_RPC_ERROR_CODES,
  EvmRpcError,
  type EvmBalanceRpc,
  type EvmBroadcastRpc,
  type EvmContractRpc,
  type EvmDAppReadRpc,
  type EvmDAppRpcCall,
  type EvmLatestBlockFee,
  type EvmRpcBlockTag,
  type EvmRpcCall,
  type EvmRpcErrorCode,
  type EvmSenderBalanceOverride,
  type EvmTransactionReceipt,
  type EvmTransactionLocation,
  type EvmTransactionRpc
} from './evm-rpc-client'
export { evmStationEstimateOverrideBalance, isEvmStateOverrideUnsupported } from './evm-rpc-client'
