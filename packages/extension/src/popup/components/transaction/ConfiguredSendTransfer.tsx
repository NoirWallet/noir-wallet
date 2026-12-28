import { useState } from 'react'
import type { TransactionGraph } from '@/core/transactions/domain'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import type { TransferReview } from '@/services/chains/wallet-runtime-client'
import { useSendTransfer, type SendTransferConfig } from '@/popup/hooks/useSendTransfer'
import type { ChainSelectorOption } from '../common/ChainSelector'
import type { NetworkSendDraft } from './network-send-form-shared'
import { SendTransferView } from './SendTransferView'

export function ConfiguredSendTransfer<
  R extends TransferReview,
  S extends { readonly status: string; readonly graph: TransactionGraph }
>({
  config,
  shareForm = false,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  routeInfo
}: {
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string, draft: NetworkSendDraft) => void
  readonly config: SendTransferConfig<R, S>
  readonly shareForm?: boolean
  readonly routeInfo?: { readonly time: string }
}) {
  const state = useSendTransfer(config)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const sourceChain = config.selection.chain.chain
  const networkIcon =
    destinationNetworks.find(option => option.id === sourceChain.id)?.icon ??
    resolveChainIconAlias(sourceChain.family, sourceChain.displayName, sourceChain.id)
  const canSelectNetwork = Boolean(onSelectDestinationNetwork) && destinationNetworks.length > 1
  return (
    <SendTransferView
      state={state}
      shareForm={shareForm}
      routeInfo={routeInfo}
      networkSelection={{
        trigger: {
          icon: networkIcon,
          ...(canSelectNetwork
            ? {
                onSelect: () => setNetworkPickerOpen(true),
                disabled: state.continueLoading || state.approving || state.review !== null
              }
            : {})
        },
        ...(canSelectNetwork && onSelectDestinationNetwork
          ? {
              picker: {
                open: networkPickerOpen,
                onOpenChange: setNetworkPickerOpen,
                selectedId: sourceChain.id,
                options: destinationNetworks,
                onSelect: (id: string) => {
                  if (id !== sourceChain.id) {
                    onSelectDestinationNetwork(id, {
                      recipient: state.recipient,
                      amount: state.maxSelected ? '' : state.amount
                    })
                  }
                }
              }
            }
          : {})
      }}
    />
  )
}
