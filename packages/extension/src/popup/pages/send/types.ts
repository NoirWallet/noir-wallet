import type { ShieldWithdrawEntry } from '@/popup/components/transaction/ConfidentialSendForm'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import type { FundingSource } from '@/types'

export type { SendSubmission } from '@/services/send/send-family'

export interface SendSourcePicker {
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
