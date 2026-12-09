import type { SendTransferSubmission } from '@/popup/components/transaction/NetworkSendForm'
import type { EvmTransferSubmission } from '@/popup/services/evm-wallet-client'

export type SendSubmission =
  | Readonly<{ family: 'evm'; value: EvmTransferSubmission }>
  | SendTransferSubmission
