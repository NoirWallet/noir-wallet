import { parseChainId } from '@/core/chains/registry'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { hasBackgroundEvmTransferCapability } from './transfer/evm-transfer'
import { createConfiguredEvmRpcClient } from '@/infrastructure/chains/evm'
import { estimateEvmFirstConfirmation } from './transfer/evm-confirmation-estimate'
import type { MessageHandlers } from '../message-dispatch'
import type { EvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'

export function createEvmConfirmationEstimateHandlers({
  evmFeatureRuntimePolicy
}: {
  evmFeatureRuntimePolicy: EvmFeatureRuntimePolicy
}) {
  return {
    GET_EVM_CONFIRMATION_ESTIMATE(message, _sender, sendResponse) {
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
  } satisfies MessageHandlers
}
