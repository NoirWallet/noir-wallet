import type { SendAsset } from '@/services/send/send-asset-order'
import type { useSendAssetFlow } from '@/popup/pages/send/hooks/use-send-asset-flow'
import { createCrossChainSendCapabilities } from '@/services/send/cross-chain-send-assets'
import { readEvmSendDestinationSupport } from '@/services/send/evm-send-catalog'

type SendFlow = ReturnType<typeof useSendAssetFlow>
export type NetworkSendDraft = Readonly<{ recipient: string; amount: string }>
export interface NetworkSendFormProps {
  readonly flow: SendFlow
  readonly selection: SendAsset
}
export interface RegisteredNetworkSendFormProps extends NetworkSendFormProps {
  readonly active: boolean
  readonly onSelectAsset: (draft: NetworkSendDraft) => void
}

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export function destinationNetworks(flow: SendFlow, selection: SendAsset) {
  return flow.destinationNetworks.map(({ chainId, switchesAsset, ...option }) => {
    if (switchesAsset) return { ...option, id: chainId }
    const support = readEvmSendDestinationSupport({
      sourceAssetId: selection.asset.asset.id,
      destinationChainId: chainId,
      capabilities: crossChainCapabilities
    })
    return {
      ...option,
      id: chainId,
      disabled: chainId !== selection.chain.chain.id && support.status === 'unavailable',
      note: chainId === selection.chain.chain.id ? undefined : support.disabledReason
    }
  })
}
