import { isSendFamily } from '@/services/send/send-family'
import type { NetworkSendFormProps } from './network-send-form-shared'
import { networkSendForms } from './network-send-forms'

export function NetworkSendForm({ flow, selection }: NetworkSendFormProps) {
  const family = selection.chain.chain.family
  if (!isSendFamily(family)) return null
  const Form = networkSendForms[family]
  return (
    <Form
      flow={flow}
      selection={selection}
      active={!flow.shieldActive && !flow.assetPickerOpen}
      onSelectAsset={draft =>
        flow.setAssetPickerState({
          key: flow.sendEntryKey,
          open: true,
          draft: {
            ...draft,
            destinationAssetId: selection.asset.asset.id,
            destinationChainId: selection.chain.chain.id
          }
        })
      }
    />
  )
}
