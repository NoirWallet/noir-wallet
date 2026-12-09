import type { CrossChainSendDraft } from '@/popup/services/cross-chain-send-assets'

export type CrossChainSendOptions = {
  draft: CrossChainSendDraft & { walletId: string; accountId: string }
  originPath: string | null
  onBack: () => void
  localDestinations?: readonly {
    option: { id: string; name: string; icon: string }
    onSelect: () => void | Promise<void>
  }[]
  onReturn: (draft: CrossChainSendDraft, action: 'network' | 'asset' | 'shield') => void
}
