import type { ShieldWithdrawEntry } from '@/popup/components/transaction/ConfidentialSendForm'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { CrossChainSendDraft } from '@/popup/services/cross-chain-send-assets'
import type { FundingSource } from '@/types'

export interface SendSourcePicker {
  mode: 'shield' | 'zcash-public'
  initial?: boolean
}

export interface SendDomainSession {
  key: string
  routeKey: string
  source: 'main' | 'shield'
  publicVisited: boolean
  publicRecipient: string
  publicAmount: string
  shieldEntry: ShieldWithdrawEntry | null
  shieldProvider: ShieldProvider
  zcashVisited: boolean
  publicZcash: boolean
  zcashInitialFundingSource: FundingSource
}

export interface SendAssetPickerState {
  key: string
  open: boolean
  resumeCrossChain?: CrossChainSendDraft
  draft?: {
    recipient: string
    amount: string
    destinationAssetId: string | null
    destinationChainId: string
  }
}
