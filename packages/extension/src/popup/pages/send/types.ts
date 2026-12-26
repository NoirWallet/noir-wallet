import type { EvmTransferSubmission } from '@/popup/services/evm-wallet-client'
import type { SendTransferSubmission } from '@/popup/components/transaction/NetworkSendForm'
import type { ShieldWithdrawEntry } from '@/popup/components/transaction/ConfidentialSendForm'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { FundingSource } from '@/types'

export type SendSubmission =
  | Readonly<{ family: 'evm'; value: EvmTransferSubmission }>
  | SendTransferSubmission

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
